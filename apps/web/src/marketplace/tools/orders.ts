import {MOCK_USDC} from "@mapae/shared";
import {formatListingPrice} from "@mapae/shared/marketplace";
import {marketReader} from "../service";
import {tag} from "../tasks/store";
import type {Plan} from "../tasks/plan";
import type {Listing} from "../checkout";
import {storedResult, type StoredOrder} from "../orders/store";
import {accepts, inspectResult} from "../orders/model";
import {vault} from "../tasks/vault";
import type {Result as Delivery} from "../tasks/model";
import {ToolError, type Sample} from "./model";
import type {Execution} from "./execute";
import {confirmation, safeHeight, settlement, type ChainReader, type OrderProof, type Settlement} from "../orders/evidence";

const WEEK = 7 * 86_400_000;
const PAGE = 10;
type Row = OrderProof &
    Pick<StoredOrder, "original" | "reply" | "requested" | "replied" | "received" | "result"> & {
        task: string;
        plan: string;
        pos: number;
        started: number;
    };

const payment = {
    matched: ["일치", "Matched"],
    mismatch: ["불일치", "Mismatch"],
    unavailable: ["조회 불가", "Unavailable"],
    unconfirmed: ["미확정", "Unconfirmed"],
    ambiguous: ["복수 전송 · 보류", "Multiple transfers · pending"],
};
const fields = {
    network: ["네트워크", "Network"],
    tx: ["거래 해시", "Transaction hash"],
    block: ["블록", "Block"],
    status: ["처리 상태", "Status"],
    token: ["토큰", "Token"],
    transfers: ["전송 수", "Transfer count"],
    amountBaseUnits: ["금액", "Amount"],
};

function outcome(proof: Settlement, row: Row, response: Delivery | null | undefined, ko: boolean, item?: Listing) {
    const t = ko ? 0 : 1;
    const check =
        response === undefined
            ? "unreadable"
            : inspectResult(
                  response,
                  {slug: item?.slug ?? "", key: item?.key ?? "", price: row.price, tx: row.tx ?? "", payer: row.payer, pay_to: row.pay_to},
                  item?.external === false,
                  item,
                  proof.state === "matched" ? proof.receipt.settledAt : null,
              );
    const delivery =
        row.received !== null
            ? ko
                ? "수령 확인"
                : "Acknowledged"
            : row.requested !== null
              ? ko
                  ? "재전달 요청 중"
                  : "Redelivery requested"
              : row.replied !== null
                ? ko
                    ? "재전달 완료 · 수령 미확인"
                    : "Resent · not acknowledged"
                : check === "unreadable"
                  ? ko
                      ? "저장 결과 조회 불가"
                      : "Stored response unavailable"
                  : check === "missing"
                    ? ko
                        ? "수령 미확인"
                        : "Not confirmed"
                    : check === "partial"
                      ? ko
                          ? "일부 응답"
                          : "Partial response"
                      : ko
                        ? "결과 저장 · 수령 미확인"
                        : "Saved · not acknowledged";
    const pending = ko ? "판정 보류" : "Not verified";
    function describe(action: string, review = pending, attention = true) {
        const block = proof.state === "matched" ? " · #" + proof.receipt.blockNumber : "";
        const summary =
            proof.state !== "matched"
                ? (ko ? "정산 " : "Settlement · ") + payment[proof.state][t]
                : !response?.text || response.truncated || row.requested !== null
                  ? delivery
                  : review;
        return {attention, summary, cells: [payment[proof.state][t] + block, delivery, review, action]};
    }
    switch (proof.state) {
        case "unavailable":
            return describe(
                ko ? "네트워크와 RPC를 확인한 후 다시 조회하세요." : "Check the network and RPC, then look up the receipt again.",
            );
        case "unconfirmed":
            return describe(ko ? "작업 관리에서 기존 주문의 정산 상태를 다시 확인하세요." : "Recheck the original order in Tasks.");
        case "mismatch":
            return describe(ko ? "지급자·수취인·금액·토큰·위임 기록을 대조하세요." : "Check payer, payee, amount, token and delegation.");
        case "ambiguous":
            return describe(
                ko ? "원거래에서 주문에 해당하는 전송을 직접 찾아보세요." : "Identify the relevant transfer in the original transaction.",
            );
    }
    if (response === undefined) return describe(ko ? "저장된 결과를 다시 조회하세요." : "Reopen the saved response.");
    if (row.requested !== null) return describe(ko ? "내 주문에서 판매자 답변을 확인하세요." : "Check My orders for a reply.");
    const recover =
        item?.external === false
            ? ko
                ? "내 주문에서 기존 티켓을 다시 받으세요."
                : "Retrieve the issued ticket in My orders."
            : ko
              ? "내 주문에서 판매자에게 재전달을 요청하세요."
              : "Request redelivery in My orders.";
    if (check === "untimed") return describe(ko ? "정산 시각을 다시 확인하세요." : "Recheck settlement time.");
    if (!accepts(check)) {
        const problem =
            check === "fields"
                ? ko
                    ? "필수 항목 누락"
                    : "Missing fields"
                : check === "time"
                  ? ko
                      ? "기준 시각 불일치"
                      : "Report time outside window"
                  : check === "wrong_ticket"
                    ? ko
                        ? "티켓 불일치"
                        : "Ticket mismatch"
                    : check === "error"
                      ? ko
                          ? "오류 응답"
                          : "Seller error"
                      : check === "invalid"
                        ? ko
                            ? "형식 오류"
                            : "Invalid format"
                        : check === "empty"
                          ? ko
                              ? "빈 응답"
                              : "Empty response"
                          : pending;
        return describe(recover, problem);
    }
    const claim = confirmation(response, proof.receipt, row.price);
    if (claim.state === "mismatch") {
        return describe(
            ko ? "원거래와 다른 항목을 판매자에게 문의하세요." : "Ask the seller about the discrepancy.",
            fields[claim.field][t] + (ko ? " 불일치" : " mismatch"),
        );
    }
    if (check === "ticket" || check === "complete" || row.received !== null)
        return describe(
            row.received !== null
                ? ko
                    ? "내 주문에 수령 기록이 있습니다."
                    : "Acknowledgement is recorded in My orders."
                : ko
                  ? "내 주문에서 내용을 확인한 뒤 수령을 표시하세요."
                  : "Review and acknowledge in My orders.",
            check === "ticket"
                ? ko
                    ? "티켓 일치"
                    : "Ticket matched"
                : check === "complete"
                  ? ko
                      ? "필수 항목 확인"
                      : "Required fields present"
                  : claim.state === "matched"
                    ? ko
                        ? "확인서 일치"
                        : "Receipt matched"
                    : ko
                      ? "구매자 확인"
                      : "Buyer confirmed",
            row.received === null,
        );
    if (claim.state !== "matched")
        return describe(
            ko ? "결제 확인서 형식이 아니에요. 원문을 검토하세요." : "Review the original response. No complete payment confirmation.",
        );
    return describe(
        ko ? "결과물의 품질은 직접 확인하세요." : "Review the quality of the delivered work separately.",
        ko ? "확인서 일치" : "Receipt matched",
        false,
    );
}

export async function reviewOrders(ctx: Execution, ko: boolean, reader?: ChainReader): Promise<Sample> {
    const {
        owner,
        at,
        deps: {db, taskKey},
    } = ctx;
    if (!owner) throw new ToolError("login_required");
    if (!db || !taskKey) throw new ToolError("offline");
    // Read settlement and delivery together under the same owner predicate. The extra row only signals more history.
    const {results} = await db
        .prepare(
            `SELECT t.payer, t.plan, s.task, s.pos, s.started, s.state, s.price, s.pay_to, s.leaf, s.tx, s.block_start,
                d.original, d.reply, d.requested, d.replied, d.received,
                CASE WHEN s.state = 'paid' THEN s.result END AS result
         FROM market_tasks t JOIN market_steps s ON t.id=s.task
         LEFT JOIN market_sales a ON a.leaf=s.leaf AND a.payer=t.payer AND a.tx=s.tx AND a.pay_to=s.pay_to AND a.price=s.price
         LEFT JOIN market_deliveries d ON d.leaf=a.leaf AND d.source='task'
         WHERE t.owner=? AND s.started>=? AND s.started<=?
         ORDER BY s.started DESC, s.task, s.pos DESC LIMIT ?`,
        )
        .bind(owner, at - WEEK, at, PAGE + 1)
        .all<Row>();
    const id = "orders";
    const title = ko ? "최근 7일 · 내 예약 주문" : "My scheduled orders · past 7 days";
    if (!results.length) {
        const text = ko ? "이 기간에 시작한 예약 결제 단계가 없어요." : "No scheduled payment steps started in this period.";
        return {id, checked: at, lines: [text], output: {title, text}};
    }
    const key = await vault(taskKey);
    const rows = results.slice(0, PAGE);
    const client = reader ?? marketReader(ctx.deps.rpcUrl);
    const safe = rows.some((r) => r.state === "paid" && r.tx) ? await safeHeight(client) : null;
    const table = [
        ko
            ? ["작업 · 단계", "시작 (UTC)", "주문 금액", "정산", "결과 수령", "내용 검수", "다음 조치", "거래"]
            : ["Task · step", "Started (UTC)", "Order total", "Settlement", "Delivery", "Review", "Next step", "Transaction"],
    ];
    const lines: string[] = [];
    const attentionRows: number[] = [];
    const rowSummary: string[] = [];
    let unavailable = 0;
    // Keep RPC requests bounded even if multiple scheduled agents share a queue worker.
    for (let i = 0; i < rows.length; i += 3) {
        const batch = await Promise.all(
            rows.slice(i, i + 3).map(async (row) => {
                const proof = await settlement(row, client, safe);
                const stored = await key.open<Plan>(tag(owner, row.task), row.plan).catch(() => null);
                const item = stored?.items?.length ? stored.items[row.pos % stored.items.length]?.listing : undefined;
                const response =
                    proof.state !== "matched" ? null : !stored ? undefined : await storedResult(key, row, owner).catch(() => undefined);
                const {attention, cells, summary} = outcome(proof, row, response, ko, item);
                const name = (stored?.name ?? (ko ? "작업" : "Task")) + " · #" + (row.pos + 1);
                const started = new Date(row.started).toISOString().slice(0, 19).replace("T", " ");
                const cost = formatListingPrice(BigInt(row.price)) + " " + MOCK_USDC.symbol;
                return {
                    attention,
                    summary,
                    offline: proof.state === "unavailable" || response === undefined,
                    values: [name, started, cost, ...cells, row.tx ?? ""],
                    line: [name, started, cost, ...cells.slice(0, 3), row.tx].filter(Boolean).join(" · "),
                };
            }),
        );
        for (const item of batch) {
            if (item.attention) attentionRows.push(lines.length);
            rowSummary.push(item.summary);
            if (item.offline) unavailable++;
            lines.push(item.line);
            table.push(item.values);
        }
    }
    const text = [
        ko ? `${rows.length}단계 중 ${attentionRows.length}건 확인 필요` : `${attentionRows.length} of ${rows.length} steps need review`,
        results.length > PAGE &&
            (ko
                ? "최신 10단계만 표시합니다. 전체 내역은 작업 관리에서 확인하세요."
                : "Only the latest 10 steps are shown. Open Tasks for full history."),
        ko
            ? "정산과 수령을 따로 확인해요. 미확정 주문은 재결제하지 마세요."
            : "Settlement and delivery are separate. Do not repay an unconfirmed order.",
    ]
        .filter(Boolean)
        .join("\n");
    return {
        id,
        lines,
        ...(unavailable === rows.length ? {unavailable: true} : {checked: at}),
        output: {title, text, table, attentionRows, rowSummary},
    };
}
