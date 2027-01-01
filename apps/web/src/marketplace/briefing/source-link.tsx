import {ArrowUpRightIcon} from "../../brand/icons";
import type {ReactNode} from "react";
import {useLocale} from "../../lib/locale";

export function Source({href, children}: {href: string; children: ReactNode}) {
    return (
        <a href={href} target="_blank" rel="noopener noreferrer">
            {children}
            <ArrowUpRightIcon size={13} aria-hidden="true" />
        </a>
    );
}
export function Stamp({at, time = false, compact = false}: {at: number; time?: boolean; compact?: boolean}) {
    const iso = new Date(at).toISOString();
    const korean = useLocale().locale === "ko" && time;
    const local = (stamp: number) => new Date(stamp + (korean ? 9 * 3_600_000 : 0)).toISOString();
    const date = local(at).slice(0, 10);
    const clock = local(at).slice(11, 16) + (korean ? " KST" : " UTC");
    const full = time ? date + " " + clock : date;
    const today = time && date === local(Date.now()).slice(0, 10);
    return (
        <time dateTime={iso} title={compact ? full : undefined}>
            {compact && today ? clock : full}
        </time>
    );
}
