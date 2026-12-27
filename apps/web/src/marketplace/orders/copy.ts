import type {Review} from "./model";

export const reason: Record<Review, [string, string]> = {
    missing: ["저장된 결과가 없습니다.", "No saved result."],
    partial: ["응답이 일부만 왔거나 보관 한도를 초과했습니다.", "Partial response or storage limit exceeded."],
    time: ["결과의 기준 시각이 주문 조건과 다릅니다.", "Report time is invalid or outside the agreed window."],
    untimed: ["정산 시각을 확인할 수 없습니다. 잠시 후 다시 확인해 주세요.", "Settlement time unavailable. Check again later."],
    empty: ["응답에 내용이 없습니다.", "The response was empty."],
    error: ["판매자 서버가 오류를 반환했습니다.", "The seller returned an error."],
    fields: ["약속한 항목이 누락됐습니다.", "Required fields are missing."],
    invalid: ["결과 형식을 확인할 수 없습니다.", "The response could not be validated."],
    unreadable: ["저장된 결과를 열지 못했습니다.", "Could not open the stored result."],
    wrong_ticket: ["주문과 일치하는 티켓이 없습니다.", "No matching ticket."],
    mismatch: ["결제 확인서가 정산 내역과 다릅니다.", "Payment confirmation does not match settlement."],
    ticket: ["티켓이 주문과 일치합니다.", "Ticket matches the order."],
    complete: ["필수 항목이 모두 있습니다.", "All required fields are present."],
    review: ["받은 내용을 확인해 주세요.", "Review the seller’s response."],
};

export const actions = {
    request: ["구매자 재전달 요청", "Buyer requested redelivery"],
    reply: ["판매자 재전달", "Seller sent the result"],
    restore: ["발급 티켓 복구", "Issued ticket retrieved"],
    receive: ["구매자 수령 확인", "Buyer acknowledged receipt"],
};
