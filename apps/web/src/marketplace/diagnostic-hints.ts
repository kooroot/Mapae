export const hints = {
    LISTING_CHANGED: ["상품 정보를 새로 불러오세요.", "Reload the listing."],
    NO_SIGNERS: ["결제 중계 서버에서 서명자 목록을 확인하세요.", "Check signer availability on the facilitator."],
    SELLER_UNAVAILABLE: ["판매자 서버에서 요청에 응답하는지 확인하세요.", "Check that the seller endpoint is available."],
    NOT_PAYMENT_REQUIRED: ["미결제 GET 요청에 HTTP 402를 반환하세요.", "Return HTTP 402 on an unpaid GET."],
    SELLER_OFFER_INVALID: ["결제 조건의 네트워크와 토큰, x402 응답 형식을 확인하세요.", "Check the network, token and x402 response format."],
    FACILITATOR_UNTRUSTED: ["결제 중계 서버의 서명자 목록을 갱신하세요.", "Refresh the seller’s facilitator signer list."],
    MANAGER_MISMATCH: ["GIWA에 배포된 DelegationManager 주소를 확인하세요.", "Check the GIWA DelegationManager address."],
    OFFER_MISMATCH: ["등록한 가격과 수취인이 실제 결제 조건과 일치해야 합니다.", "Match the listed price and payee exactly."],
    UNAVAILABLE: ["잠시 후 다시 검사하세요.", "Try again shortly."],
};
