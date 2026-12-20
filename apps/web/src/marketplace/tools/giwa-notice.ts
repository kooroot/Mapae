import {giwaDate, giwaNotice} from "../briefing/sources";
import {feeds} from "../briefing/api";
import type {Sample} from "./model";
import {observedTime} from "./monitor";

const ymd = (at: number) => new Date(at).toISOString().slice(0, 10);

// Only one explicit Sepolia schedule can be used. A published date never proves activation.
function planned(text: string) {
    const rows = [...text.matchAll(/^\*[ \t]+(?:테스트넷|Testnet) \(Sepolia\):[ \t]*([^\n]+)/gim)];
    if (rows.length !== 1) return null;
    const row = rows[0]![1]!.replaceAll("*", "").replaceAll("`", "").trim();
    const ko =
        /^(\d{4}년 \d{1,2}월 \d{1,2}일)(?: (오전|오후) (\d{1,2})시 (\d{1,2})분(?: (\d{1,2})초)? KST)?(?: \(Unix timestamp: (\d+)\))?$/.exec(
            row,
        );
    const en = /^([a-z]+ \d{1,2}, \d{4})(?: at (\d{1,2}):(\d{2})(?::(\d{2}))? KST)?(?: \(Unix timestamp: (\d+)\))?$/i.exec(row);
    const at = giwaDate(ko?.[1] ?? en?.[1] ?? "");
    if (at === null) return null;
    const unix = ko?.[6] ?? en?.[5];
    if (!ko?.[2] && !en?.[2]) return unix ? null : ymd(at);
    if (ko && (Number(ko[3]) < 1 || Number(ko[3]) > 12)) return null;
    const h = ko ? (Number(ko[3]) % 12) + (ko[2] === "오후" ? 12 : 0) : Number(en?.[2]);
    const m = Number(ko?.[4] ?? en?.[3]);
    const s = Number(ko?.[5] ?? en?.[4] ?? 0);
    if (h > 23 || m > 59 || s > 59) return null;
    if (unix && Number(unix) !== at / 1000 + (h - 9) * 3600 + m * 60 + s) return null;
    return ymd(at) + " " + [h, m, ...(s ? [s] : [])].map((v) => String(v).padStart(2, "0")).join(":") + " KST";
}

export function readNotice(body: string, now: number) {
    const text = body.split(/^# Agent Instructions\b/m, 1)[0]!.replaceAll("\r", "");
    const notice = giwaNotice(text, now);
    if (!notice || text.match(/^# /gm)?.length !== 1 || text.match(/^> (?:공지일자|Notice date):/gm)?.length !== 1) return null;
    const networks = text.match(/^> (?:적용 네트워크|Target Network):[^\n]*/gim);
    const target = networks?.length === 1 && /:[ \t]*GIWA (?:테스트넷|Testnet) \(Sepolia\)$/i.test(networks[0]!.trim());
    const required = /노드 운영자는 반드시 [^.\n]{0,40}업데이트해야|node operators must (?:update|upgrade)\b/i.test(text);
    const exempt = /노드 운영자는 별도로 업데이트할 필요가 없|node operators do not need to (?:upgrade|update)\b/i.test(text);
    const action = !target || required === exempt ? "unknown" : required ? "required" : "exempt";
    return {
        ...notice,
        target,
        action,
        planned: target ? planned(text) : null,
        version: /^upgrade\s+(\d+[a-z]?)\b/i.exec(notice.title)?.[1]?.toLowerCase(),
        bridge: /브리지|브릿지|출금|\bbridge\b|\bwithdrawals?\b/i.test(text),
    };
}

type Notice = {value: NonNullable<ReturnType<typeof readNotice>>; checked: number} | null;

function guidance(aligned: boolean, node: boolean, action: string, bridge: boolean, ko: boolean) {
    if (!aligned)
        return ko
            ? "한영 공지의 버전·대상·일정·지침을 함께 확인할 수 없어요. 두 원문을 대조하세요."
            : "The two notices cannot be corroborated. Compare the original versions, networks, schedules and instructions.";
    if (!node) {
        if (bridge)
            return ko
                ? "브리지 연동 앱이라면 입출금과 출금 완료 처리를 점검하세요."
                : "If your app uses the bridge, test deposits and withdrawal finalization.";
        return ko
            ? "앱이 사용하는 RPC와 컨트랙트의 변경 사항을 확인하세요."
            : "Review changes to the RPC methods and contracts your app uses.";
    }
    if (action === "required")
        return ko
            ? "운영 중인 노드 버전을 공지의 필수 버전과 대조하세요."
            : "Compare your running node version with the release requirements.";
    if (action === "exempt")
        return ko
            ? "노드의 동기화 상태와 최신 블록 수신을 확인하세요."
            : "Check node sync and confirm you are receiving new blocks.";
    return ko ? "원문의 노드 운영 지침을 확인하세요." : "Check the node operator instructions in the notice.";
}

export function noticeReport(korean: Notice, english: Notice, node: boolean, ko: boolean): Sample {
    const one = ko ? korean : english;
    const other = ko ? english : korean;
    const links = [
        {title: "GIWA Docs · 한국어", url: feeds.ko},
        {title: "GIWA Docs · English", url: feeds.en},
    ];
    const title = ko ? "공식 공지" : "Official notice";
    const id = "notice";
    if (!one && !other)
        return {
            id,
            unavailable: true,
            lines: [],
            output: {
                title,
                links,
                verdict: "unknown",
                summary: ko ? "공지 미확인" : "Notice unavailable",
                text: ko
                    ? "공지를 읽지 못했어요. 조치 여부는 미확인입니다."
                    : "Notice unavailable. Check the official instructions.",
            },
        };
    const current = one ?? other!;
    const n = current.value;
    const peer = other?.value;
    const aligned =
        !!one &&
        !!peer &&
        n.target &&
        peer.target &&
        !!n.version &&
        n.version === peer.version &&
        n.at === peer.at &&
        !!n.planned &&
        n.planned === peer.planned &&
        n.action === peer.action;
    const action = aligned ? n.action : "unknown";
    const rule =
        action === "required"
            ? ko
                ? "노드 업데이트 필수"
                : "Node update required"
            : action === "exempt"
              ? ko
                  ? "노드 업데이트 불필요"
                  : "Node update not required"
              : ko
                ? "노드 조치 여부 확인 필요"
                : "Check node requirements";
    const target = n.target ? "GIWA Sepolia" : ko ? "대상 네트워크 미확인" : "Network unconfirmed";
    const date = (ko ? "공지일 " : "Published ") + ymd(n.at);
    const time = (ko ? "예정 " : "Planned ") + (n.planned ?? (ko ? "미확인" : "unknown"));
    const recommendation = guidance(aligned, node, action, n.bridge || !!peer?.bridge, ko);
    const lines = [n.title, target, date, time, rule, recommendation];
    const checked = one && other ? Math.min(one.checked, other.checked) : current.checked;
    return {
        id,
        lines,
        checked,
        ...(!one || !other ? {unavailable: true} : {}),
        output: {
            title: n.title,
            links,
            verdict: action === "unknown" ? "unknown" : node && action === "exempt" ? "clear" : "review",
            summary:
                node || action === "unknown" || action === "required"
                    ? rule
                    : n.bridge || peer?.bridge
                      ? ko
                          ? "브리지 연동 확인"
                          : "Check bridge integration"
                      : ko
                        ? "앱 연동 확인"
                        : "Check app integration",
            advice: recommendation,
            text: [
                target + " · " + rule,
                date + " · " + time,
                ko ? "공지 일정만으로 적용 완료를 판단하지 않아요." : "A scheduled date does not confirm activation.",
                (ko ? "마패 권장 · " : "Mapae suggests · ") + recommendation,
                (ko ? "자료 확인 " : "Checked ") + observedTime(checked),
            ].join("\n"),
        },
    };
}
