import {MarketError} from "../client";
import {ToolError, type Failure} from "./model";
const issues: Record<Failure | string, [string, string]> = {
    blocked: ["공개 HTTPS 주소와 사이트의 수집 허용 범위를 확인하세요.", "Check that the HTTPS site is public and allows automated reads."],
    redirect: ["이 주소는 이동을 요청해요. 브라우저에서 최종 주소를 복사해 주세요.", "Use the final HTTPS address after the redirect."],
    fetch: ["페이지를 읽지 못했어요. 주소와 접속 상태를 확인하세요.", "Couldn’t read this page. Check the URL and availability."],
    size: ["자료가 너무 커요. 더 작은 페이지나 12MB 이하의 파일을 사용하세요.", "Use a smaller page or a file up to 12 MB."],
    unsupported: ["이 형식은 읽을 수 없어요. 정적 HTML, 마크다운, 텍스트 또는 JSON을 선택하세요.", "Use a static HTML, Markdown, text or JSON page."],
    empty: [
        "읽을 수 있는 내용이 없어요. 검색어를 줄이거나 원문을 직접 입력해 보세요.",
        "No readable content. Shorten the keyword or use source text.",
    ],
    no_price: [
        "가격을 식별하지 못했어요. 가격이 본문에 표시되는 주소를 입력하세요.",
        "Couldn’t identify a price. Use a page with a listed price.",
    ],
    no_release: [
        "공개 정식 릴리스를 찾지 못했어요. 저장소 이름을 확인하세요.",
        "No public stable release found. Check the repository name.",
    ],
    citation:["요약의 출처 번호가 원문 목록과 맞지 않습니다. 요약 단계를 빼고 원문을 확인해 주세요.","The summary has missing or invalid references. Run without the summary to review the original sources."],
    ai_offline: ["AI가 응답하지 않았어요. 잠시 후 다시 실행하세요.", "AI is unavailable. Try again shortly."],
    rate_limited: ["호출 한도에 도달했어요. 잠시 후 다시 시도하세요.", "Usage limit reached. Please try again later."],
    offline: ["결과를 확인할 수 없어요. 연결을 확인하고 다시 시도하세요.", "Couldn’t confirm the result. Check your connection and retry."],
    agent_limit: ["에이전트는 12개, 실행 중인 예약은 5개까지 저장할 수 있어요.", "Save up to 12 agents and keep up to 5 schedules active."],
    stale: [
        "다른 실행이나 수정이 있었어요. 내 에이전트에서 다시 열어 주세요.",
        "There’s another run or edit. Reopen the agent from your library.",
    ],
    login_required: [
        "로그인 상태를 확인하세요. 지갑을 바꿨다면 다시 로그인하세요.",
        "Check your sign-in. Sign in again after switching wallets.",
    ],
    invalid_request: ["입력한 내용과 설정을 다시 확인하세요.", "Check your inputs and settings."],
    timeout: ["응답 시간이 지났어요. 잠시 후 다시 확인하세요.", "Timed out. Try again in a moment."],
    table: [
        "열을 구분하지 못했어요. 탭이나 쉼표로 정리해 다시 시도하세요.",
        "Couldn’t align the table. Try a tab or comma separated file.",
    ],
    truncated: ["답변이 잘렸어요. 문서를 나눠서 실행하세요.", "The answer was cut short. Split your document and retry."],
    no_schedule: ["현재 예약을 변경할 수 없어요.", "Scheduling is unavailable for this agent."],
    sensitive: ["개인 키나 인증 정보로 보이는 내용은 지운 뒤 실행하세요.", "Remove possible secrets or credentials before continuing."],
    count: ["필요한 입력 수를 확인하세요. 자료는 한 줄에 하나씩 입력해 주세요.", "Check the required inputs. Use one URL per line."],
    url: [
        "서로 다른 공개 HTTPS 주소를 입력하세요. 인증 정보, 추적 매개변수, #은 제외하세요.",
        "Use unique public HTTPS URLs without tokens, tracking parameters or fragments.",
    ],
    repository: ["소유자/저장소 형식으로 입력해 주세요.", "Enter an owner/repository pair."],
    address: ["유효한 공개 지갑 주소를 입력하세요.", "Enter a valid public address."],
    hash: ["0x로 시작하는 트랜잭션 해시를 입력하세요.", "Enter a transaction hash starting with 0x."],
    signal_threshold: ["가격 차이는 0 초과 100% 이하, 시간당 펀딩비는 0 초과 0.5% 이하로 입력하세요.", "Choose a positive gap up to 100% and positive hourly funding up to 0.5%."],
    threshold: ["0보다 큰 금액을 소수점 여섯 자리까지 입력하세요.", "Use a positive amount with up to six decimal places."],
    length: [
        "총 16,000자 이내로 줄이거나 PDF 페이지 범위를 좁혀 주세요.",
        "Use up to 16,000 characters in total or select fewer PDF pages.",
    ],
    add_ai: ["추가 지시를 사용하려면 AI 후속 단계를 넣어 주세요.", "Add an AI step for your custom instructions."],
    pages: ["PDF에서 한 번에 최대 25페이지를 선택하세요.", "Select up to 25 PDF pages at a time."],
    scans: ["스캔 문서는 한 번에 5페이지까지 읽을 수 있어요.", "Select up to five scanned pages at a time."],
    file: ["파일을 열 수 없어요. 잠금이나 손상 여부를 확인하세요.", "Couldn’t open the file. Check for password protection or damage."],
};
export function issue(code: string, ko: boolean) {
    return (issues[code] ?? issues.invalid_request!)[ko ? 0 : 1];
}
export function failure(e: unknown, ko: boolean) {
    return issue(e instanceof ToolError ? e.code : e instanceof MarketError && Object.hasOwn(issues, e.code) ? e.code : "offline", ko);
}
