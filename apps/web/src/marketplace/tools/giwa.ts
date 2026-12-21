import {MOCK_USDC} from "@mapae/shared";
import {formatListingPrice, MARKETPLACE_FACILITATOR_URL} from "@mapae/shared/marketplace";
import {feeds} from "../briefing/api";
import {snapshot} from "../briefing/snapshot";
import {copy} from "../briefing/labels";
import {giwaStatus} from "../briefing/sources";
import {SOURCES} from "../briefing/topics";
import {SELLER_ORIGIN} from "../checkout";
import {currentListing, inspectListing} from "../checkout-api";
import {hints} from "../diagnostic-hints";
import type {Service} from "../service";
import type {Execution} from "./execute";
import {noticeReport, readNotice} from "./giwa-notice";
import {listingRef, ToolError, type Plan, type Sample, type Snapshot} from "./model";
import {outgoing} from "./public-web";
import {observedTime} from "./monitor";

function networkReport(status: {checked: number; value: NonNullable<ReturnType<typeof giwaStatus>>} | null, ko: boolean): Sample {
    const id = "network";
    const title = ko ? "GIWA 서비스 상태" : "GIWA service status";
    const links = [{title: "GIWA Status", url: SOURCES.status}];
    if (!status?.value.network)
        return {
            id,
            unavailable: true,
            lines: [],
            output: {
                title,
                links,
                verdict: "unknown",
                summary: ko ? "상태 미확인" : "Status unknown",
                text: [
                    ko
                        ? "테스트넷 상태 미확인 · 공식 상태 페이지를 확인하세요."
                        : "Testnet status unknown. Check the official status page.",
                    ...(status?.value.alerts ?? []),
                ].join("\n"),
            },
        };
    const t = copy[ko ? "ko" : "en"];
    const {level, network, maintenance, alerts} = status.value;
    const lines = [t.status[level], "GIWA Sepolia · " + t.network[network], t.planned + " · " + maintenance, ...alerts];
    const text = [...lines, t.checked + " " + observedTime(status.checked)];
    const review = level !== "none" || network !== "operational" || maintenance > 0;
    if (review) {
        text.push(
            ko
                ? "배포 전에 공식 상태 페이지에서 영향 범위와 복구 상황을 확인하세요."
                : "Review affected services and recovery updates before releasing.",
        );
    }
    return {
        id,
        lines,
        checked: status.checked,
        output: {
            title,
            links,
            verdict: review ? "review" : "clear",
            text: text.join("\n"),
            summary:
                network !== "operational"
                    ? t.network[network]
                    : level !== "none"
                      ? t.status[level]
                      : maintenance
                        ? t.planned + " · " + maintenance
                        : t.network[network],
        },
    };
}

async function offerReport(input: string, service: Service, at: number, ko: boolean, prior?: string): Promise<Sample> {
    const ref = listingRef(input);
    if (!ref) throw new ToolError("invalid_request");
    const id = "offer";
    const reference = "x402 · " + input;
    const links = [
        {title: ko ? "상품 등록 정보" : "Published listing", url: SELLER_ORIGIN + "/s/" + ref.slug},
        {title: ko ? "결제 중계 서버" : "Facilitator", url: MARKETPLACE_FACILITATOR_URL + "/supported"},
    ];
    const listing = await currentListing(service, ref).catch(() => null);
    const title = listing ? listing.shop + " · " + listing.name : reference;
    if (!listing || (listing.external && !service.db))
        return {
            id,
            unavailable: true,
            lines: [],
            output: {
                title,
                links,
                verdict: "unknown",
                summary: ko ? "등록 정보 미확인" : "Listing unavailable",
                text: ko
                    ? "현재 등록 조건을 읽지 못했어요. 상점과 상품 공개 상태를 확인하세요."
                    : "Terms unavailable. Check whether this listing is still public.",
            },
        };
    if (listing.fields?.length) {
        const text = ko
            ? "입력값이 필요한 상품입니다. 개발자 도구에서 직접 확인하세요."
            : "This item needs input. Check it manually in Developer tools.";
        return {
            id,
            lines: [text],
            checked: at,
            output: {
                title,
                text: reference + "\n" + text,
                links,
                verdict: "unknown",
                summary: ko ? "추가 입력 필요" : "Input required",
            },
        };
    }
    const result = await inspectListing(service, listing, {});
    const priceChanged = prior !== undefined && prior !== listing.price;
    const priceNote = priceChanged
        ? (ko ? "등록가 변경" : "Listed price changed") + " · " + prior + " → " + listing.price + " " + MOCK_USDC.symbol
        : "";
    const lines = [(ko ? "수취인 " : "Payee ") + listing.payTo];
    if (!result.ok) {
        const unavailable = result.code === "NO_SIGNERS" || result.code === "SELLER_UNAVAILABLE";
        const reason = (hints[result.code as keyof typeof hints] ?? hints.UNAVAILABLE)[ko ? 0 : 1];
        const problem =
            (unavailable ? (ko ? "조회 불가" : "Unavailable") : ko ? "조건 확인 필요" : "Check terms") + " · " + result.code;
        return {
            id,
            lines: [...lines, problem],
            ...(unavailable ? {unavailable: true} : {checked: at, listedPrice: listing.price}),
            output: {
                title,
                links,
                verdict: unavailable ? "unknown" : "review",
                summary: unavailable ? (ko ? "조회 불가" : "Unavailable") : ko ? "결제 조건 확인" : "Check terms",
                advice: reason,
                text: [
                    reference,
                    problem,
                    reason,
                    priceNote || (ko ? "등록가 " : "Listed price ") + listing.price + " " + MOCK_USDC.symbol,
                    ...lines,
                ].join("\n"),
            },
        };
    }
    const state = ko ? "HTTP 402 · 등록 조건과 일치" : "HTTP 402 · Matches the listing";
    lines.push(state, result.network + " · " + result.asset, (ko ? "중계 서명자 수 " : "Facilitator signers ") + result.signers);
    return {
        id,
        lines,
        checked: at,
        listedPrice: listing.price,
        output: {
            title,
            links,
            verdict: priceChanged ? "review" : "clear",
            summary: priceNote || listing.price + " " + MOCK_USDC.symbol + (ko ? " · 일치" : " · Match"),
            text: [
                reference,
                state,
                priceNote,
                ko
                    ? "서명 없는 요청으로 조건만 확인했어요. 결제와 결과 전달은 시험하지 않았어요."
                    : "Unsigned request only. Settlement and delivery were not tested.",
            ]
                .filter(Boolean)
                .join("\n"),
            table: [
                ko ? ["항목", "확인한 값"] : ["Field", "Observed value"],
                ...(prior ? [[ko ? "직전 등록가" : "Previously listed", prior + " " + MOCK_USDC.symbol]] : []),
                [ko ? "등록가" : "Listed", listing.price + " " + MOCK_USDC.symbol],
                [ko ? "요청액" : "Requested", formatListingPrice(BigInt(result.amount)) + " " + MOCK_USDC.symbol],
                [ko ? "수취인" : "Payee", result.payTo],
                [ko ? "네트워크" : "Network", result.network],
                [ko ? "토큰" : "Token", result.asset],
                [ko ? "서명자 수" : "Signers", String(result.signers)],
            ],
        },
    };
}

export async function giwaCheck(plan: Plan, {deps, at}: Execution, previous: Snapshot[]): Promise<Sample[]> {
    const ko = plan.locale === "ko",
        fetcher = outgoing(deps);
    const cache = await deps.cache?.catch(() => undefined);
    const prior = previous.find((s) => s.id === "offer")?.listedPrice;
    const url = new URL("https://marketplace.mapae.io");
    const notice = (language: "ko" | "en") =>
        snapshot(url, fetcher, at, cache, "ops-" + language, feeds[language], 1800, 65536, (text) => readNotice(text, at));
    const [status, korean, english, offer] = await Promise.all([
        snapshot(url, fetcher, at, cache, "status", feeds.status, 120, 65536, (text) => giwaStatus(JSON.parse(text))),
        notice("ko"),
        notice("en"),
        plan.inputs[0] ? offerReport(plan.inputs[0], {base: SELLER_ORIGIN, db: deps.db, fetcher}, at, ko, prior) : null,
    ]);
    const samples = [noticeReport(korean, english, plan.focus === "node", ko), networkReport(status, ko)];
    if (offer) samples.push(offer);
    return samples;
}
