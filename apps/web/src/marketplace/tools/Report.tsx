import {ArrowUpRightIcon, CheckIcon, CopyIcon, DownloadIcon} from "../../brand/icons";
import {ReviewReport} from "./ReviewReport";
import {useState} from "react";
import type {Result} from "./model";
import {csv} from "./tables";
import {ReportText} from "./ReportText";

export function CopyText({value, ko, label}: {value: string; ko: boolean; label?: string}) {
    const [state, set] = useState<"ok" | "manual">();
    return (
        <>
            <button
                type="button"
                className="mapae-action mapae-action-secondary"
                onClick={async () => {
                    try {
                        await navigator.clipboard.writeText(value);
                        set("ok");
                    } catch {
                        set("manual");
                    }
                }}
            >
                {state === "ok" ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
                {state === "ok" ? (ko ? "복사됨" : "Copied") : (label ?? (ko ? "복사" : "Copy"))}
            </button>
            {state === "manual" && (
                <textarea
                    readOnly
                    aria-label={ko ? "직접 복사" : "Copy manually"}
                    onFocus={(e) => e.currentTarget.select()}
                    value={value}
                />
            )}
        </>
    );
}
function download(data: string, type: "txt" | "csv") {
    const a = document.createElement("a");
    const url = URL.createObjectURL(
        new Blob([data], {type: type === "csv" ? "text/csv;charset=utf-8" : "text/plain;charset=utf-8"}),
    );
    a.href = url;
    a.download = "mapae-" + new Date().toISOString().slice(0, 10) + "." + type;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function when(at: number, ko: boolean, zone?: string) {
    return new Date(at).toLocaleString(ko ? "ko-KR" : "en-GB", {dateStyle: "medium", timeStyle: "short", timeZone: zone});
}
export function Report({result, ko}: {result: Result; ko: boolean}) {
    const text = result.outputs
        .map((o) =>
            [
                o.title,
                o.text,
                o.table?.map((row) => row.join("\t")).join("\n"),
                o.links?.map((l) => l.title + " " + l.url).join("\n"),
            ]
                .filter(Boolean)
                .join("\n"),
        )
        .join("\n\n");
    const orders = result.review === "orders";
    const actions = (
        <div className="kit-row">
            <CopyText key={result.at} ko={ko} value={text} label={orders ? (ko ? "전체 복사" : "Copy all") : undefined} />
            <button type="button" className="mapae-action mapae-action-secondary" onClick={() => download(text, "txt")}>
                <DownloadIcon size={15} /> {orders ? (ko ? "전체 TXT" : "Full TXT") : "TXT"}
            </button>
            {result.review &&
                result.outputs.map(
                    ({table}, i) =>
                        table &&
                        table.length > 1 && (
                            <button className="mapae-action mapae-action-secondary" type="button" key={i} onClick={() => download(csv(table), "csv")}>
                                <DownloadIcon size={15} /> {orders ? (ko ? "전체 CSV 저장" : "Export all as CSV") : "CSV"}
                            </button>
                        ),
                )}
        </div>
    );
    if (result.review)
        return (
            <ReviewReport result={result} ko={ko} date={when(result.at, ko)} key={result.at}>
                {actions}
            </ReviewReport>
        );
    return (
        <div className="kit-report">
            <div className="kit-row kit-muted">
                <time dateTime={new Date(result.at).toISOString()}>{when(result.at, ko)}</time>
                {result.change !== "initial" && (
                    <b>{result.change === "changed" ? (ko ? "변경됨" : "Changed") : ko ? "변화 없음" : "Unchanged"}</b>
                )}
            </div>
            {result.outputs.map((o, i) => (
                <article key={i}>
                    <h3>{o.title}</h3>
                    <div className="kit-body" dir="auto" role="group" aria-label={o.title} tabIndex={0}>
                        {o.markdown ? <ReportText text={o.text} /> : o.text}
                    </div>
                    {o.table && o.table.length > 1 && (
                        <>
                            <div tabIndex={0} className="kit-table">
                                <table>
                                    <thead>
                                        <tr>
                                            {o.table[0]?.map((s, j) => (
                                                <th key={j} scope="col">
                                                    {s}
                                                </th>
                                            ))}
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {o.table.slice(1).map((row, r) => (
                                            <tr key={r}>
                                                {row.map((s, j) => (
                                                    <td key={j}>{s}</td>
                                                ))}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <button className="kit-link" type="button" onClick={() => download(csv(o.table!), "csv")}>
                                <DownloadIcon size={15} /> {ko ? "CSV 저장" : "CSV export"}
                            </button>
                        </>
                    )}
                    {o.links?.length ? (
                        <div className="kit-links">
                            {o.links.map(({url, title}, k) => (
                                <a key={k} href={url} target="_blank" rel="noopener noreferrer nofollow">
                                    {title}
                                    <ArrowUpRightIcon size={13} />
                                </a>
                            ))}
                        </div>
                    ) : null}
                </article>
            ))}
            {result.ai && (
                <p className="kit-note">
                    {ko
                        ? "AI가 작성한 초안입니다. 숫자와 인용은 원문을 확인하세요."
                        : "AI-generated draft. Check figures and citations against the original."}
                </p>
            )}
            {actions}
        </div>
    );
}
