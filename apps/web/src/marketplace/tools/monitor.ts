import {diffArrays} from "diff";
import {tokenHash} from "../../lib/siwe-session";
import {limit} from "./catalog";
import {extract, type Extracted} from "./extract";
import {ToolError, type Plan, type Sample, type Snapshot} from "./model";
import type {PublicReader} from "./public-web";

const stock = [
    [
        /out[\s_-]*of[\s_-]*stock|discontinued|sold[\s_-]*out|unavailable|품절|재고\s*없|판매\s*(?:종료|중지)|일시\s*중단/i,
        ["품절·판매 중단", "Out of stock"],
    ],
    [/pre[\s_-]*order|back[\s_-]*order|예약\s*(?:배송|구매|주문|판매)/i, ["예약 주문", "Preorder"]],
    [
        /in[\s_-]*stock|limitedavailability|add to (?:bag|cart)|buy now|재고\s*(?:있|보유)|장바구니에 담기|바로\s*구매|구매\s*가능/i,
        ["구매 가능", "Available"],
    ],
] as const;
const money = /(?:[$€£₩¥]|(?:USD|AUD|KRW|EUR|JPY|GBP)\s*)\s*\d[\d,.]*|\d[\d,.]*\s*(?:원|엔|달러|USD|EUR|JPY|KRW)/gi;
const vacancy =
    /채용|모집|구인|경력|신입|엔지니어|개발자|디자이너|인턴|매니저|engineer|developer|designer|manager|intern|hiring|career|vacanc|jobs?\/|recruit|position|operations|analyst|remote/i;
const pricing =
    /요금|무료|유료|원당|요청|호출|토큰|한도|월간|플랜|가격|monthly|free|quota|calls?|requests?|per (?:year|month|second|day)|token|pricing|tiers?|credits?/i;
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
function select(plan: Plan, page: Extracted, url: string): Sample {
    const ko = plan.locale === "ko";
    const includes = (line: string) => line.toLowerCase().includes(plan.focus.toLowerCase());
    const relevant = page.lines.filter(includes);
    const output: Sample["output"] = {title: page.title, text: "", links: [{title: new URL(url).hostname, url}]};
    let lines: string[];
    if (plan.tool === "stock") {
        const saved = plan.focus ? [] : stock.filter(([r]) => page.availability.some((v) => r.test(v)));
        const hits = saved.length ? saved : stock.filter(([r]) => relevant.some((v) => r.test(v)));
        if (!hits.length) throw new ToolError("empty");
        lines = hits.map(([, label]) => label[ko ? 0 : 1]);
        output.text =
            lines.length === 1
                ? lines[0]!
                : (ko ? "옵션에 따라 상태가 다를 수 있어요. " : "Multiple availability signals. ") + lines.join(" · ");
    } else if (plan.tool === "price") {
        lines = unique(!plan.focus && page.prices.length ? page.prices : relevant.flatMap((line) => line.match(money) ?? []));
        if (!lines.length) throw new ToolError("no_price");
        output.text = lines.slice(0, 20).join(" · ");
    } else if (plan.tool === "jobs" || plan.tool === "notices") {
        const entries = page.entries.filter(
            (e) => includes(e.title) && (plan.tool === "notices" || !!plan.focus || vacancy.test(e.title + " " + e.url)),
        );
        lines = unique(entries.map((e) => e.title + " — " + e.url));
        if (!lines.length)
            lines = unique(relevant.filter((v) => v.length > 4 && (plan.tool === "notices" || !!plan.focus || vacancy.test(v))));
        if (!lines.length && !page.lines.length) throw new ToolError("empty");
        output.links!.push(...entries.slice(0, 15));
        output.text = lines.length
            ? (ko ? "일치하는 항목 " : "Matching items · ") +
              lines.length +
              (ko ? "개" : "") +
              (entries.length ? "" : "\n" + lines.slice(0, 15).join("\n"))
            : ko
              ? "일치하는 공고가 없어요."
              : "No matching listings.";
    } else {
        lines = plan.tool === "pricing" ? relevant.filter((l) => pricing.test(l) || !!l.match(money)) : relevant;
        if (!lines.length) throw new ToolError("empty");
        output.text = lines.join("\n").slice(0, 2200);
    }
    return {id: url, lines: lines.slice(0, 3000), output};
}
export async function monitor(plan: Plan, reader: PublicReader) {
    const samples: Sample[] = [];
    for (const value of plan.inputs) {
        const page = await reader(value);
        samples.push(select(plan, await extract(page), page.url));
    }
    return samples;
}

export const observedTime = (at: number) => new Date(at).toISOString().slice(0, 16).replace("T", " ") + " UTC";

// Compare only observations, never generated prose, timestamps or fetch durations.
export async function compareSamples(samples: Sample[], previous: Snapshot[], ko: boolean) {
    const snapshots: Snapshot[] = [];
    let changed = false;
    for (const {output, ...observation} of samples) {
        const {id, lines, unavailable} = observation;
        const prior = previous.find((s) => s.id === id);
        // A failed source must not overwrite its last successful comparison point.
        if (unavailable) {
            snapshots.push({...(prior ?? {id, lines: [], digest: ""}), unavailable: true});
            if (prior?.checked) output.text += "\n" + (ko ? "마지막 확인 " : "Last confirmed ") + observedTime(prior.checked);
            if (previous.length && !prior?.unavailable) changed = true;
            continue;
        }
        const digest = await tokenHash(JSON.stringify(lines));
        const current: string[] = [];
        let size = 0;
        for (const line of lines.slice(0, limit.lines)) {
            const item = line.slice(0, 350);
            if ((size += item.length) > 9000) break;
            current.push(item);
        }
        snapshots.push({...observation, lines: current, digest});
        // Cursor windows are disjoint. Only a new matching transfer merits an alert.
        if (observation.throughBlock !== undefined) {
            if (prior && lines.length) changed = true;
            continue;
        }
        if (prior?.unavailable) {
            changed = true;
            output.text = (ko ? "다시 확인할 수 있어요." : "Source available again.") + "\n" + output.text;
            if (!prior.digest) continue;
        }
        // The listing renders its price delta separately from the line-by-line diff.
        if (prior && prior.listedPrice !== observation.listedPrice) changed = true;
        if (prior?.digest === digest) continue;
        if (prior) {
            changed = true;
            const chunks = diffArrays(prior.lines, current);
            const add = chunks
                .filter((c) => c.added)
                .flatMap((c) => c.value)
                .slice(0, 12);
            const remove = chunks
                .filter((c) => c.removed)
                .flatMap((c) => c.value)
                .slice(0, 12);
            const summary = [
                add.length ? (ko ? "새로 확인" : "Added") + "\n" + add.map((i) => "+ " + i).join("\n") : "",
                remove.length ? (ko ? "이전 값" : "Removed") + "\n" + remove.map((i) => "− " + i).join("\n") : "",
            ]
                .filter(Boolean)
                .join("\n\n");
            output.text =
                (summary || (ko ? "순서 또는 미리보기 밖 내용이 바뀌었어요." : "Order or content beyond the preview changed.")) +
                "\n\n" +
                output.text;
        } else if (previous.length) changed = true;
    }
    const change = !previous.length
        ? ("initial" as const)
        : changed || samples.length !== previous.length
          ? ("changed" as const)
          : ("same" as const);
    return {snapshots, change};
}
