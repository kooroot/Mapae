import {limit} from "./catalog";

const base = "/document-assets/";
export const fileLimit = 12 * 1024 * 1024;
export type Scan = {text: string; scanned: number; pages: number};
export type Progress = (page: number, total: number, ocr: boolean) => void;

export async function readDocument(
    file: File,
    pageStart: number,
    pageEnd: number,
    languages: string[],
    progress: Progress,
    signal: AbortSignal,
): Promise<Scan> {
    if (file.size > fileLimit || !file.size) throw Error("size");
    if (/\.(txt|tsv|csv|md)$/i.test(file.name)) {
        const text = (await file.text()).trim();
        if (!text || text.includes("\0")) throw Error("empty");
        if (text.length > limit.text * 5) throw Error("length");
        return {text, scanned: 0, pages: 1};
    }
    let worker: import("tesseract.js").Worker | undefined;
    const scan = async (source: HTMLCanvasElement) => {
        signal.throwIfAborted();
        if (!worker) {
            const {createWorker, OEM} = await import("tesseract.js");
            signal.throwIfAborted();
            worker = await createWorker(languages, OEM.LSTM_ONLY, {
                workerPath: base + "worker.min.js",
                workerBlobURL: false,
                corePath: base,
                langPath: base,
                cacheMethod: "none",
                errorHandler: () => {},
            });
        }
        signal.throwIfAborted();
        const {data} = await worker.recognize(source);
        return data.text.trim();
    };
    const abort = () => {
        void worker?.terminate();
    };
    signal.addEventListener("abort", abort, {once: true});
    try {
        if (/\.(png|jpg|jpeg|webp)$/i.test(file.name)) {
            progress(1, 1, true);
            const img = await createImageBitmap(file);
            const canvas = document.createElement("canvas");
            try {
                const scale = Math.min(1, 2600 / Math.max(img.width, img.height));
                canvas.width = Math.round(img.width * scale);
                canvas.height = Math.round(img.height * scale);
                const ctx = canvas.getContext("2d")!;
                ctx.fillStyle = "#fff";
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            } finally {
                img.close();
            }
            const text = await scan(canvas);
            if (!text) throw Error("empty");
            return {text, scanned: 1, pages: 1};
        }
        if (!/\.pdf$/i.test(file.name)) throw Error("unsupported");
        const {getDocument, GlobalWorkerOptions, AnnotationMode} = await import("pdfjs-dist");
        GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
        const task = getDocument({
            data: new Uint8Array(await file.arrayBuffer()),
            maxImageSize: 14_000_000,
            useWasm: false,
            useSystemFonts: true,
            disableFontFace: true,
            standardFontDataUrl: location.origin + base + "standard_fonts/",
            cMapUrl: location.origin + base + "cmaps/",
            cMapPacked: true,
        });
        const cancel = () => {
            void task.destroy();
        };
        signal.addEventListener("abort", cancel, {once: true});
        try {
            const doc = await task.promise;
            const first = pageStart,
                last = Math.min(pageEnd || doc.numPages, doc.numPages);
            if (first < 1 || first > last || !Number.isInteger(first) || !Number.isInteger(last) || last - first >= 25)
                throw Error("pages");
            const pages: string[] = [];
            let scanned = 0;
            for (let i = first; i <= last; i++) {
                signal.throwIfAborted();
                progress(i, last, false);
                const page = await doc.getPage(i),
                    items = await page.getTextContent();
                let text = "";
                for (const item of items.items) {
                    if ("str" in item) text += item.str + (item.hasEOL ? "\n" : " ");
                    if (text.length > limit.text * 5) throw Error("length");
                }
                if (!text.trim()) {
                    if (scanned >= 5) throw Error("scans");
                    progress(i, last, true);
                    const canvas = document.createElement("canvas");
                    const unit = page.getViewport({scale: 1});
                    const viewport = page.getViewport({scale: Math.min(2.5, 2500 / Math.max(unit.width, unit.height))});
                    canvas.width = Math.ceil(viewport.width);
                    canvas.height = Math.ceil(viewport.height);
                    await page.render({canvas, viewport, annotationMode: AnnotationMode.DISABLE}).promise;
                    text = await scan(canvas);
                    scanned++;
                    canvas.width = canvas.height = 0;
                }
                page.cleanup();
                if (!text.trim()) throw Error("empty");
                pages.push("[p. " + i + "]\n" + text.trim());
                if (pages.join("\n").length > limit.text * 5) throw Error("length");
            }
            return {text: pages.join("\n\n"), scanned, pages: doc.numPages};
        } finally {
            signal.removeEventListener("abort", cancel);
            await task.destroy();
        }
    } finally {
        signal.removeEventListener("abort", abort);
        await worker?.terminate();
    }
}
