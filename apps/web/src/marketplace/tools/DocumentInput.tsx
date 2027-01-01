import {UploadIcon} from "../../brand/icons";
import {useEffect, useRef, useState} from "react";
import {issue} from "./messages";

export function DocumentInput({
    ko,
    onText,
    disabled,
    onBusy,
}: {
    ko: boolean;
    onBusy: (busy: boolean) => void;
    onText: (text: string) => void;
    disabled: boolean;
}) {
    const [first, setFirst] = useState("1"),
        [last, setLast] = useState("");
    const [lang, language] = useState(ko ? "kor+eng" : "eng");
    const [note, setNote] = useState(""),
        [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const current = useRef<AbortController | null>(null);
    useEffect(() => () => current.current?.abort(), []);
    async function load(file: File) {
        setError("");
        setNote("");
        setBusy(true);
        onBusy(true);
        const ctrl = new AbortController();
        current.current = ctrl;
        try {
            if (import.meta.env.SSR) return;
            const {readDocument} = await import("./documents");
            const result = await readDocument(
                file,
                Number(first),
                Number(last),
                lang.split("+"),
                (page, total, ocr) => {
                    if (!ctrl.signal.aborted)
                        setNote(
                            (ocr ? (ko ? "글자 인식" : "Recognizing text") : ko ? "페이지 읽는 중" : "Reading page") +
                                " · " +
                                page +
                                "/" +
                                total,
                        );
                },
                ctrl.signal,
            );
            if (ctrl.signal.aborted) return;
            onText(result.text);
            setNote(
                (ko ? "읽기 완료 · 원본 " + result.pages + "쪽" : "Read · " + result.pages + " source pages") +
                    (result.scanned ? " · OCR " + result.scanned : "") +
                    (ko
                        ? " · 결과를 확인하세요. 인식이 틀리면 언어를 바꾸고 다시 읽어 주세요."
                        : " · Check the result. For OCR errors, change language and read again."),
            );
        } catch (e) {
            if (!ctrl.signal.aborted) {
                setNote("");
                const code = e instanceof Error ? e.message : "";
                setError(issue(["size", "empty", "length", "pages", "scans"].includes(code) ? code : "file", ko));
            }
        } finally {
            if (!ctrl.signal.aborted) {
                setBusy(false);
                onBusy(false);
            }
        }
    }
    return (
        <div className="kit-file">
            <div className="kit-row">
                <label className="mapae-action mapae-action-secondary" aria-disabled={busy || disabled}>
                    <UploadIcon size={16} />
                    {ko ? "기기에서 읽기" : "Read file"}
                    <input
                        type="file"
                        disabled={busy || disabled}
                        accept=".pdf,.txt,.tsv,.csv,.md,.png,.jpg,.jpeg,.webp"
                        onChange={(e) => {
                            const file = e.currentTarget.files?.[0];
                            e.currentTarget.value = "";
                            if (file) void load(file);
                        }}
                    />
                </label>
                <div className="kit-page-range">
                    <label>
                        {ko ? "PDF 범위" : "PDF pages"}{" "}
                        <input
                            type="number"
                            data-page
                            min={1}
                            disabled={busy || disabled}
                            value={first}
                            aria-label={ko ? "시작 페이지" : "First page"}
                            onChange={(e) => setFirst(e.target.value)}
                        />
                    </label>
                    <span>–</span>
                    <input
                        type="number"
                        data-page
                        min={1}
                        disabled={busy || disabled}
                        value={last}
                        placeholder={ko ? "끝" : "End"}
                        aria-label={ko ? "마지막 페이지" : "Last page"}
                        onChange={(e) => setLast(e.target.value)}
                    />
                </div>
                {busy && (
                    <button
                        type="button"
                        className="kit-link"
                        onClick={() => {
                            current.current?.abort();
                            setNote("");
                            setBusy(false);
                            onBusy(false);
                        }}
                    >
                        {ko ? "중단" : "Stop"}
                    </button>
                )}
            </div>
            <label className="kit-ocr">
                {ko ? "사진·스캔 글자 인식" : "Photo and scan OCR"}
                <select value={lang} disabled={busy || disabled} onChange={(e) => language(e.target.value)}>
                    <option value="kor+eng">한국어 + English</option>
                    <option value="kor">한국어</option>
                    <option value="eng">English</option>
                </select>
            </label>
            <p className="kit-muted">
                {ko
                    ? "PDF 25쪽 · 스캔 5쪽 · 사진 · TXT · CSV · 최대 12MB. 원본 파일은 기기에서 처리하고 아래 글만 전송해요."
                    : "PDF up to 25 pages or 5 scanned pages, images, TXT or CSV. 12 MB max. Files stay on this device. Only the text below is sent."}
            </p>
            {note && <small role="status">{note}</small>}
            {error && (
                <p role="alert" className="mkt-error">
                    {error}
                </p>
            )}
        </div>
    );
}
