import {readFileSync, readdirSync} from "node:fs";
import {createRequire} from "node:module";
import {dirname, join} from "node:path";
import type {Plugin} from "vite";

// OCR and PDF workers run as same-origin files. Keep their lazy data out of both
// the Worker bundle and every other site. No CDN or user-controlled file paths.
export function documentAssets(): Plugin {
    const resolve = createRequire(import.meta.url).resolve;
    const files = new Map<string, string>();
    const add = (name: string, source: string) => files.set("document-assets/" + name, source);
    const pdf = dirname(resolve("pdfjs-dist/package.json"));
    const ocr = dirname(resolve("tesseract.js/package.json"));
    const core = dirname(resolve("tesseract.js-core/package.json"));
    add("pdf.worker.min.mjs", join(pdf, "build/pdf.worker.min.mjs"));
    add("pdf-LICENSE.txt", join(pdf, "LICENSE"));
    for (const folder of ["cmaps", "standard_fonts"])
        for (const name of readdirSync(join(pdf, folder))) {
            add(folder + "/" + name, join(pdf, folder, name));
        }
    add("worker.min.js", join(ocr, "dist/worker.min.js"));
    add("worker.min.js.LICENSE.txt", join(ocr, "dist/worker.min.js.LICENSE.txt"));
    add("ocr-LICENSE.txt", join(ocr, "LICENSE.md"));
    add("ocr-core-LICENSE.txt", join(core, "LICENSE"));
    for (const variant of ["", "-simd", "-relaxedsimd"]) {
        const name = "tesseract-core" + variant + "-lstm.wasm.js";
        add(name, join(core, name));
    }
    for (const lang of ["eng", "kor"]) {
        const name = lang + ".traineddata.gz";
        add(name, resolve("@tesseract.js-data/" + lang + "/4.0.0_best_int/" + name));
    }
    return {
        name: "mapae-document-assets",
        applyToEnvironment: (env) => env.name === "client",
        generateBundle() {
            for (const [fileName, path] of files) this.emitFile({type: "asset", fileName, source: readFileSync(path)});
        },
        configureServer(server) {
            server.middlewares.use((req, res, next) => {
                const source = files.get(req.url?.slice(1) ?? "");
                if (!source) return next();
                res.setHeader("Content-Type", /\.m?js$/.test(source) ? "text/javascript" : "application/octet-stream");
                res.end(readFileSync(source));
            });
        },
    };
}
