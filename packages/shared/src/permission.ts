import {keccak256, type Hex} from "viem";

/**
 * 사람이 읽는 권한 ID — `#` + keccak256(permissionContext)의 앞 8자리 hex, 대문자.
 *
 * Studio가 권한 카드에 찍고 MCP 서버가 `mapae_status`로 돌려주는 같은 값이다. 사용자는
 * 두 화면의 ID를 맞춰 보는 것으로 확장 프로그램이 어느 권한을 들고 있는지 안다. 그래서
 * 계산은 여기 한 곳에만 둔다 — 두 벌이면 한쪽이 바뀐 날부터 같은 권한이 다른 ID로 보인다.
 *
 * permission context 원문은 bearer 값이라 화면에 내지 않는다. 해시 앞자리만으로는 원문을
 * 되돌릴 수 없고, 32비트면 한 사람이 든 권한 몇 개를 구별하기에 충분하다.
 */
export function permissionId(permissionContext: Hex): string {
    return `#${keccak256(permissionContext).slice(2, 10).toUpperCase()}`;
}
