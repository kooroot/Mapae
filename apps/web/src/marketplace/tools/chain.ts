import {MOCK_USDC, explorerAddressUrl, explorerTxUrl, fromTokenAmount, toTokenAmount} from "@mapae/shared";
import {getAddress, type Hex, type PublicClient} from "viem";
import {walletAnalysis} from "./portfolio";
import {marketData} from "../data-api";
import {marketReader} from "../service";
import type {Execution} from "./execute";
import {label} from "./catalog";
import {ToolError, type Plan, type Sample} from "./model";

async function costs(ctx: Execution, ko: boolean, title: string): Promise<Sample> {
    const {
        owner,
        deps: {db},
        at,
    } = ctx;
    if (!owner || !db) throw new ToolError("login_required");
    const rows = await db
        .prepare(
            `SELECT s.agent,SUM(s.price) AS paid, COUNT(*) AS n
        FROM market_tasks t JOIN market_steps s ON s.task=t.id
        WHERE t.owner=? AND s.state='paid' AND s.started>=? AND s.started<=?
        GROUP BY s.agent ORDER BY paid DESC,s.agent LIMIT 101`,
        )
        .bind(owner, at - 30 * 86400000, at)
        .all<{agent: string; paid: number; n: number}>();
    const data = rows.results.slice(0, 100);
    const amounts = data.map((r) => {
        if (!Number.isSafeInteger(r.paid)) throw new ToolError("size");
        return [r.agent, String(r.n), fromTokenAmount(BigInt(r.paid))];
    });
    const total = data.reduce((n, r) => n + BigInt(r.paid), 0n);
    const caption = ko ? "최근 30일 · 시작 시각 기준 확정된 예약 결제" : "Last 30 days · Confirmed scheduled payments by start time";
    const trunc = rows.results.length > 100 ? (ko ? " · 상위 100개만 집계" : " · Top 100 only") : "";
    return {
        id: "costs",
        lines: amounts.map((r) => r.join(" · ")),
        output: {
            title,
            text: caption + trunc + "\n" + fromTokenAmount(total) + " " + MOCK_USDC.symbol,
            table: [[ko ? "에이전트" : "Agent", ko ? "건수" : "Count", MOCK_USDC.symbol], ...amounts],
        },
    };
}
export async function onchain(plan: Plan, ctx: Execution, client?: PublicClient): Promise<Sample[]> {
    const ko = plan.locale === "ko",
        title = label(plan.tool, plan.locale) + " · GIWA Sepolia";
    if (plan.tool === "costs") return [await costs(ctx, ko, title)];
    const reader = client ?? marketReader(ctx.deps.rpcUrl);
    if (plan.tool === "wallet") return walletAnalysis(plan, reader);
    const value = plan.inputs[0]!;
    const tx = plan.tool === "transaction";
    const data = await marketData(
        tx ? {tool: "receipt", value: value as Hex} : {tool: "flows", value: getAddress(value)},
        reader,
        plan.tool === "outliers" ? toTokenAmount(plan.focus) : undefined,
    );
    const origin = {id: value};
    const links = [{title: ko ? "기와 탐색기" : "GIWA explorer", url: tx ? explorerTxUrl(value) : explorerAddressUrl(value)}];
    if (data.tool === "receipt") {
        if (data.state === "unconfirmed")
            return [
                {
                    ...origin,
                    lines: ["pending"],
                    output: {title, links, text: ko ? "확정 내역을 찾지 못했어요." : "No confirmed receipt found."},
                },
            ];
        const state = data.state === "success" ? (ko ? "성공" : "Success") : ko ? "실패" : "Reverted";
        const text = [
            state,
            (ko ? "포함 블록 " : "Mined in block ") + data.mined,
            "Gas " + data.gasUsed,
            (ko ? "테스트 토큰 전송 " : "Token transfers ") + data.count,
        ].join(" · ");
        return [
            {
                ...origin,
                lines: [text],
                output: {
                    title,
                    links,
                    text: text + (data.count > 10 ? (ko ? " · 처음 10건" : " · First 10 shown") : ""),
                    table: [
                        [ko ? "보낸 주소" : "From", ko ? "받은 주소" : "To", MOCK_USDC.symbol],
                        ...data.transfers.map((t) => [t.from, t.to, t.amount]),
                    ],
                },
            },
        ];
    }
    if (data.tool !== "flows") throw new ToolError("offline");
    const period = (ko ? "블록 " : "Blocks ") + data.fromBlock + "–" + data.block;
    if (plan.tool === "outliers") {
        const hits = data.flagged!;
        return [
            {
                ...origin,
                lines: hits.entries.map((e) => e.hash + "#" + e.index + " · " + e.amount),
                output: {
                    title,
                    text:
                        period +
                        "\n" +
                        plan.focus +
                        (ko ? ` ${MOCK_USDC.symbol} 이상 출금 ` : ` ${MOCK_USDC.symbol} or more sent · `) +
                        hits.count +
                        (ko ? "건 · 최근 최대 20건 표시" : " transfers · Latest 20 shown"),
                    links: [
                        ...links,
                        ...hits.entries
                            .slice(0, 5)
                            .map((e) => ({title: "Tx " + e.hash.slice(0, 10) + "…", url: explorerTxUrl(e.hash)})),
                    ],
                    table: [
                        [ko ? "블록" : "Block", ko ? "받은 주소" : "To", MOCK_USDC.symbol],
                        ...hits.entries.map((e) => [e.block, e.party, e.amount]),
                    ],
                },
            },
        ];
    }
    const totals =
        (ko ? "입금 " : "In ") +
        data.received +
        (ko ? " · 출금 " : " · Out ") +
        data.sent +
        (ko ? " · 순변동 " : " · Net ") +
        data.net +
        ` ${MOCK_USDC.symbol}`;
    return [
        {
            ...origin,
            lines: [totals, ...data.recent.map((e) => e.hash + "#" + e.index)],
            output: {
                title,
                links,
                text:
                    period +
                    "\n" +
                    totals +
                    (data.periods && data.count
                        ? "\n" +
                          (ko
                              ? `${data.periods.blocks}블록씩 비교한 순유입 · ${data.periods.prior.net} → ${data.periods.current.net} ${MOCK_USDC.symbol} (변화 ${data.periods.delta})`
                              : `Net over successive ${data.periods.blocks}-block intervals · ${data.periods.prior.net} → ${data.periods.current.net} ${MOCK_USDC.symbol} (change ${data.periods.delta})`)
                        : ""),
                table: [
                    [ko ? "시작 블록" : "From block", ko ? "입금" : "In", ko ? "출금" : "Out", ko ? "순변동" : "Net"],
                    ...data.intervals.map((row) => [row.start, row.received, row.sent, row.net]),
                ],
            },
        },
    ];
}
