#!/usr/bin/env bash
# Mapae 백엔드 d4ab192 -> c1643b4 (VM, systemd + Bun). 순서: check, prepare, stop, switch, start. 되돌리기: rollback.
# 비밀값은 출력하지 않는다. DB는 지우거나 되돌리지 않는다.
set -euo pipefail

# ── 여기만 채운다 ───────────────────────────────────────────────
FAC=""      # 정산 유닛        예: mapae-facilitator.service
SEL=""      # 판매자 유닛
REV=""      # 권한 회수 유닛
BOOT=""     # 계정 생성 유닛
EXTRA=""    # 같은 소스나 DB를 쓰는 타이머·서비스를 공백으로 구분. 매시간 백업 타이머를 꼭 넣는다
FAC_PORT=8081 SEL_PORT=3001 REV_PORT=8082 BOOT_PORT=8083
DATA=""     # facilitator, seller, revocation, bootstrap 폴더가 들어 있는 DB 폴더의 절대 경로
PREP=/srv/mapae-prep
PUBLIC_FAC=https://facilitator.mapae.io
# ────────────────────────────────────────────────────────────────

OLD=d4ab19232d196d7eeee06ce547c0f6ded717abbf
NEW=c1643b4dff58500161387ddbc06ba99d2f3be1b0
REPO=${REPO:-https://github.com/kooroot/Mapae.git}
STATE=$HOME/.mapae-upgrade-c1643b4
FAC_DB=$DATA/facilitator/facilitator.sqlite SEL_DB=$DATA/seller/seller.sqlite

say() { printf '\n== %s\n' "$*"; }
die() { printf '\n중단: %s\n' "$*" >&2; exit 1; }
pid() { local p; p=$(systemctl show -p MainPID --value "$1"); [ "$p" != 0 ] || die "$1 이 실행 중이 아닙니다"; echo "$p"; }
active() { [ "$(systemctl is-active "$1" || true)" = active ]; }
# 값 하나만 꺼낸다. 다른 환경 변수는 출력하지 않는다.
env_of() { sudo cat "/proc/$(pid "$1")/environ" | tr '\0' '\n' | sed -n "s/^$2=//p"; }
own() { sudo -u "$OWNER" -H "$@"; }
at() { sudo -u "$OWNER" -H sh -c 'cd "$0" && exec "$@"' "$@"; }
head_of() { own git -C "$DIR" rev-parse HEAD; }
healthy() { curl -fsS -m 8 "http://127.0.0.1:$1/health" 2>/dev/null | grep -q '"ok":true'; }
# DB 파일의 소유자로, 읽기 전용으로 연다.
q() {
    sudo -u "$(sudo stat -c %U "$1")" "$BUN" --no-env-file -e \
        'import {Database} from "bun:sqlite"; const d = new Database(process.argv[1], {readonly: true}); d.exec("PRAGMA busy_timeout=5000"); console.log(Object.values(d.query(process.argv[2]).get())[0]);' "$1" "$2"
}
unresolved() { q "$SEL_DB" "SELECT COUNT(*) FROM payment_identifiers WHERE settled_at IS NULL"; }
paused() { q "$SEL_DB" "SELECT COUNT(*) FROM arcade_outings WHERE state='paused' AND json_extract(data,'\$.pending.header') IS NOT NULL"; }
# RPC 주소의 경로에 키가 들어 있을 수 있어 호스트 뒤를 지운다.
logs() { sudo journalctl -u "$1" --since "$2" -o cat --no-pager | sed -E 's#(https?://[^/?\# "]+)[^ "]*#\1#g'; }
# shellcheck source=/dev/null
load() { [ -f "$STATE" ] || die "먼저 check를 실행하세요"; . "$STATE"; }

check() {
    say "네 서비스"
    local u p dir bun v first=""
    for u in "$FAC" "$SEL" "$REV" "$BOOT"; do
        p=$(pid "$u"); dir=$(sudo readlink "/proc/$p/cwd"); bun=$(sudo readlink "/proc/$p/exe")
        case "$bun" in *"(deleted)") die "$u 가 켜진 뒤 Bun이 교체됐습니다. Bun 변경은 따로 진행하세요";; */bun) ;; *) die "$u 의 실행 파일이 bun이 아닙니다: $bun";; esac
        v=$("$bun" --version 2>/dev/null || sudo -u "$(sudo stat -c %U "$bun")" "$bun" --version)
        printf '1.4.5\n%s\n' "$v" | sort -VC || die "$u 의 Bun이 $v 입니다. 1.4.5로 먼저 올리세요(d4ab192 그대로, 별도 작업)"
        while [ "$dir" != / ] && ! sudo test -e "$dir/.git"; do dir=$(dirname "$dir"); done
        [ "$dir" != / ] || die "$u 의 Git 폴더를 찾지 못했습니다"
        [ -z "$first" ] && first=$dir; [ "$dir" = "$first" ] || die "$u 만 다른 폴더($dir)를 씁니다"
        ! sudo cat "/proc/$p/cmdline" | tr '\0' '\n' | grep -qx -- --hot || die "$u 가 --hot으로 실행 중입니다. 소스를 바꾸면 실행 중에 코드가 바뀝니다"
        echo "$u  계정 $(systemctl show -p User --value "$u")  Bun $v"
        systemctl show -p Requires,Wants,BindsTo,PartOf,TriggeredBy "$u" | grep -i mapae | sed 's/^/    /' || true
    done
    DIR=$first; OWNER=$(sudo stat -c %U "$DIR/.git"); BUN=$bun
    own "$BUN" --version >/dev/null || die "$OWNER 계정이 $BUN 을 실행하지 못합니다"

    say "소스: $DIR (소유자 $OWNER)"
    [ "$(head_of)" = "$OLD" ] || die "현재 커밋이 d4ab192가 아닙니다: $(head_of)"
    [ -z "$(own git -C "$DIR" status --porcelain --untracked-files=no --ignore-submodules=all)" ] || die "고친 파일이 있습니다. git status로 이유를 확인하세요"
    echo "d4ab192, 고친 파일 없음"

    say "상태"
    healthy "$FAC_PORT" || die "정산 /health 실패(포트 $FAC_PORT)"; healthy "$SEL_PORT" || die "판매자 /health 실패(포트 $SEL_PORT)"
    healthy "$REV_PORT" || die "회수 /health 실패(포트 $REV_PORT)"; healthy "$BOOT_PORT" || die "계정 생성 /health 실패(포트 $BOOT_PORT)"
    echo "네 서비스 모두 정상"
    echo "판매자의 FACILITATOR_URL: $(env_of "$SEL" FACILITATOR_URL | sed -E 's#(https?://[^/?\# ]+).*#\1#' | grep . || echo '환경에 없음(코드 기본값 127.0.0.1:8081)')"
    local n; n=$(unresolved); echo "미확정 결제 ID: $n (5000 이상이면 되돌릴 수 없음)"; [ "$n" -lt 5000 ] || die "되돌리기가 막힌 상태입니다"
    echo "결제 결과를 못 받은 외출: $(paused)"
    df -h "$DATA" "$DIR" | sed 's/^/    /'

    say "같은 소스를 쓰는 다른 프로세스와 타이머 (EXTRA에 넣을 것)"
    sudo sh -c 'for p in /proc/[0-9]*; do d=$(readlink "$p/cwd") || continue; case "$d/" in "$0"/*) echo "$(cat "$p/comm")  $(sed -n "s/^0:://p" "$p/cgroup")";; esac; done 2>/dev/null' "$DIR" | sort -u
    systemctl list-timers --all --no-pager
    echo; echo "EXTRA 현재 값: ${EXTRA:-(비어 있음)}"
    # 모두 통과했을 때만 적는다. 새 버전에서 다시 실행해도 되돌리기에 쓸 값이 남는다.
    printf 'DIR=%q\nOWNER=%q\nBUN=%q\n' "$DIR" "$OWNER" "$BUN" > "$STATE"
}

prepare() {
    load; rm -f "$STATE.prepared"; say "새 버전을 별도 폴더에서 준비 (서비스는 계속 실행)"
    own git -C "$DIR" fetch --no-recurse-submodules origin
    own git -C "$DIR" cat-file -e "$NEW^{commit}"
    sudo test -d "$PREP/.git" || { sudo install -d -o "$OWNER" "$PREP"; own git clone -q "$REPO" "$PREP"; }
    own git -C "$PREP" checkout -q --detach "$NEW"
    at "$PREP" "$BUN" install --frozen-lockfile
    at "$PREP" "$BUN" run build:seller

    say "정산 서버의 RPC가 새 버전에 필요한 기능을 주는지"
    own tee "$PREP/apps/facilitator-erc7710/preflight.ts" >/dev/null <<'TS'
import {giwaSepolia, redactForLog} from "@mapae/shared";
import {throttledHttp} from "@mapae/delegation";
import {createPublicClient} from "viem";
import {giwaSepolia as viemGiwa} from "viem/chains";
import {requireSimulation} from "./redemption";
const client = createPublicClient({chain: giwaSepolia, transport: throttledHttp(process.env.GIWA_SEPOLIA_RPC_URL!)});
try {
    await requireSimulation(client, "0x000000000000000000000000000000000000dEaD");
    console.log("PASS eth_simulateV1");
    const code = await client.getCode({address: viemGiwa.contracts.multicall3.address});
    if (!code || code === "0x") throw new Error("Multicall3 has no code");
    console.log("PASS Multicall3");
} catch (error) { console.log("FAIL", redactForLog(error)); process.exitCode = 1; }
TS
    [ -n "$(env_of "$FAC" GIWA_SEPOLIA_RPC_URL)" ] || die "정산 프로세스 환경에 GIWA_SEPOLIA_RPC_URL이 없습니다. 어디서 읽는지 먼저 확인하세요"
    # 주소만 root로 읽어 표준 입력으로 넘긴다. 패키지 코드는 root로 실행하지 않는다.
    env_of "$FAC" GIWA_SEPOLIA_RPC_URL | own sh -c 'IFS= read -r GIWA_SEPOLIA_RPC_URL && export GIWA_SEPOLIA_RPC_URL && cd "$0" && exec "$1" --no-env-file preflight.ts' \
        "$PREP/apps/facilitator-erc7710" "$BUN" || die "이 RPC로는 새 정산 서버가 켜지지 않습니다. 배포하지 마세요"
    touch "$STATE.prepared"
    say "준비 완료. 기존 백업을 한 번 실행하고 GCS에 네 파일이 올라간 것을 확인한 다음 stop으로 넘어가세요"
}

stop() {
    load; [ "${1:-}" = rollback ] || [ -f "$STATE.prepared" ] || die "먼저 prepare를 끝내세요"
    [ -n "$EXTRA" ] || die "EXTRA가 비어 있습니다. 백업 타이머를 넣으세요. 정말 없으면 EXTRA=none"
    local need free; need=$(sudo du -sk "$DATA" | cut -f1); free=$(df -Pk "$DATA" | awk 'NR==2 {print $4}')
    [ "$free" -gt $((need * 2 + 102400)) ] || die "복사본을 둘 공간이 부족합니다"
    trap 'echo; echo "서비스가 멈춰 있을 수 있습니다. 지금 소스 그대로 다시 켜려면: bash $0 start" >&2' ERR

    say "멈추기: 타이머, 판매자, 정산, 회수, 계정 생성 순서"
    local u open=0
    if [ "$EXTRA" != none ]; then for u in $EXTRA; do sudo systemctl stop "$u"; done; fi
    sudo systemctl stop "$SEL"
    if active "$FAC"; then
        for _ in $(seq 1 60); do
            open=$(q "$FAC_DB" "SELECT COUNT(*) FROM settlement_intents WHERE terminal_event_id IS NULL")
            [ "$open" = 0 ] && break; echo "처리 중인 결제 $open 건, 기다립니다"; sleep 5
        done
        if [ "$open" != 0 ] && [ "${1:-}" != rollback ]; then
            start_one "$SEL" "$SEL_PORT"; start_extra; die "5분이 지나도 처리 중인 결제가 있어 판매자를 다시 켰습니다. 소스는 그대로입니다"
        fi
    fi
    for u in "$FAC" "$REV" "$BOOT"; do sudo systemctl stop "$u"; done
    all_stopped
    [ -z "$(sudo sh -c 'find /proc/[0-9]*/fd -lname "$0/*" 2>/dev/null || true' "$DATA")" ] || die "아직 DB를 열고 있는 프로세스가 있습니다. bash $0 start 로 다시 켜고 EXTRA를 확인하세요"

    local copy; copy=$(dirname "$DATA")/cold-copies/$(date -u +%Y%m%dT%H%M%SZ)
    sudo install -d -m 700 "$(dirname "$copy")" "$copy"; sudo cp -a "$DATA/." "$copy/"
    trap - ERR
    echo "멈춘 상태의 복사본: $copy (서명된 결제 정보가 있으니 밖으로 옮기지 마세요)"
}

all_stopped() {
    local u; for u in "$FAC" "$SEL" "$REV" "$BOOT"; do ! active "$u" || die "$u 가 아직 실행 중입니다"; done
}

switch() {
    load; all_stopped
    say "소스 전환: ${1:0:7}"
    own git -C "$DIR" checkout -q --detach "$1"
    at "$DIR" "$BUN" install --frozen-lockfile
    at "$DIR" "$BUN" run build:seller
    local built; built=$(own grep -c doubtful "$DIR/packages/seller/dist/index.js" || true)
    if [ "$1" = "$NEW" ]; then [ "$built" -gt 0 ]; else [ "$built" = 0 ]; fi || die "판매자 라이브러리가 이 버전으로 만들어지지 않았습니다"
    echo "소스와 판매자 라이브러리 모두 ${1:0:7}"
}

start_one() {
    local since; since=$(date '+%F %T')
    active "$1" || { sudo systemctl reset-failed "$1" 2>/dev/null || true; sudo systemctl start "$1"; }
    for _ in $(seq 1 60); do healthy "$2" && break; sleep 2; done
    if ! healthy "$2" || [ "$(systemctl show -p NRestarts --value "$1")" != 0 ]; then
        logs "$1" "$since" | tail -20; die "$1 이 정상으로 켜지지 않았습니다. 되돌리려면: bash $0 rollback"
    fi
    echo "$1 정상"
    [ "$1" != "$FAC" ] || logs "$1" "$since" | grep -E '^ +(budget|payer|address|sellers|rate) ' || true
}

start_extra() { local u; [ "$EXTRA" = none ] || for u in $EXTRA; do sudo systemctl start "$u"; echo "$u 다시 켬"; done; }

start() {
    load; say "켜기: 정산, 판매자, 회수, 계정 생성, 타이머 순서 (소스 $(head_of | cut -c1-7))"
    start_one "$FAC" "$FAC_PORT"
    local ok=; for _ in $(seq 1 15); do curl -fsS -m 10 "$PUBLIC_FAC/health" 2>/dev/null | grep -q '"ok":true' && ok=1 && break; sleep 4; done
    [ -n "$ok" ] || die "$PUBLIC_FAC 이 응답하지 않습니다. 판매자를 켜기 전에 터널을 확인하고 start를 다시 실행하세요"
    echo "공개 정산 주소 정상"
    start_one "$SEL" "$SEL_PORT"; start_one "$REV" "$REV_PORT"; start_one "$BOOT" "$BOOT_PORT"
    start_extra
    say "결과"
    systemctl show -p Id,ActiveState,ActiveEnterTimestamp,NRestarts "$FAC" "$SEL" "$REV" "$BOOT"
    echo "커밋 $(head_of)"
    if [ "$(head_of)" = "$NEW" ]; then
        curl -fsS -m 8 "http://127.0.0.1:$REV_PORT/health" | grep -q relayerBudgetLimitWei && echo "회수 서버: 새 가스 한도 적용됨" || echo "회수 서버: 새 가스 한도가 안 보입니다. 확인하세요"
    fi
    echo "미확정 결제 ID $(unresolved), 결제 결과를 못 받은 외출 $(paused)"
}

rollback() {
    load; [ "$(unresolved)" -lt 5000 ] || die "미확정 결제 ID가 5000 이상이라 이전 버전은 새 결제를 모두 거절합니다. 되돌리지 말고 새 버전에서 고치세요"
    stop rollback; switch "$OLD"; start
}

for u in "$FAC" "$SEL" "$REV" "$BOOT"; do [ -n "$u" ] || die "파일 위쪽의 유닛 이름을 채우세요"; done
[ -n "$DATA" ] || die "파일 위쪽의 DATA를 채우세요"
case "${1:-}" in
    check|prepare|stop|start|rollback) "$1";;
    switch) switch "$NEW";;
    *) echo "사용법: bash $0 check | prepare | stop | switch | start | rollback"; exit 2;;
esac
