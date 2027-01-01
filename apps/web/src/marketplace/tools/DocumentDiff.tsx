import {DetailsSummary} from "../../components/DetailsSummary";
import {diffLines} from "diff";
import {useMemo} from "react";

export function DocumentDiff({before, after, ko}: {before: string; after: string; ko: boolean}) {
    const changes = useMemo(() => {
        const chunks = diffLines(before, after, {stripTrailingCr: true, maxEditLength: 700, timeout: 100});
        if (!chunks) return null;
        let a = 1,
            b = 1;
        return chunks.flatMap((c) => {
            const row = {line: c.added ? b : a, added: !!c.added, text: c.value.replace(/\n$/, "")};
            if (!c.added) a += c.count;
            if (!c.removed) b += c.count;
            return c.added || c.removed ? [row] : [];
        });
    }, [before, after]);
    if (!changes)
        return (
            <p className="kit-muted">
                {ko
                    ? "차이가 많아 줄별 미리보기를 생략했어요. 범위를 좁혀 주세요."
                    : "Too many changes for a line preview. Select a smaller excerpt."}
            </p>
        );
    if (!changes.length) return <p className="kit-next">{ko ? "두 원문이 같아요." : "The two source texts match."}</p>;
    return (
        <details className="kit-diff" open>
            <DetailsSummary>{ko ? "원문 변경 · 기기에서 비교" : "Source changes · On this device"}</DetailsSummary>
            <div>
                {changes.map((row, i) => (
                    <p key={i} data-added={row.added}>
                        <b>
                            {row.added ? "+ B" : "− A"}
                            {row.line}
                        </b>
                        <span>{row.text}</span>
                    </p>
                ))}
            </div>
        </details>
    );
}
