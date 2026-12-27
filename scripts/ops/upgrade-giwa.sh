#!/usr/bin/env bash
# Mapae 백엔드 c1643b4 -> GIWA QuickNode 및 주문 복구 (VM, systemd + Bun). 순서: check, prepare, stop, switch, start. 되돌리기: rollback.
# 비밀값은 출력하지 않는다. DB는 지우거나 되돌리지 않는다.
set -euo pipefail
umask 077

# ── 여기만 채운다 ───────────────────────────────────────────────
FAC=""      # 정산 유닛        예: mapae-facilitator.service
SEL=""      # 판매자 유닛
REV=""      # 권한 회수 유닛
BOOT=""     # 계정 생성 유닛
BUILDER=""  # 패키지 설치와 빌드에 쓸 일반 계정. root는 쓸 수 없다. 소스 폴더 주인이 일반 계정이면 그 계정
EXTRA=""    # 같은 소스나 DB를 쓰는 타이머·서비스를 공백으로 구분. 매시간 백업 타이머를 꼭 넣는다
FAC_PORT=8081 SEL_PORT=3001 REV_PORT=8082 BOOT_PORT=8083
DATA=""     # facilitator, seller, revocation, bootstrap 폴더가 들어 있는 DB 폴더의 절대 경로
PREP=/srv/mapae-prep-giwa
PUBLIC_FAC=https://facilitator.mapae.io
# ────────────────────────────────────────────────────────────────

BASE=c1643b4dff58500161387ddbc06ba99d2f3be1b0
REPO=${REPO:-https://github.com/kooroot/Mapae.git}
STATE=$HOME/.mapae-upgrade-giwa
cd /   # 실행한 폴더의 설정 파일이 끼어들지 않게
FAC_DB=$DATA/facilitator/facilitator.sqlite SEL_DB=$DATA/seller/seller.sqlite

say() { printf '\n== %s\n' "$*"; }
die() { printf '\n중단: %s\n' "$*" >&2; exit 1; }
pid() { local p; p=$(systemctl show -p MainPID --value "$1"); [ "$p" != 0 ] || die "$1 이 실행 중이 아닙니다"; echo "$p"; }
active() { [ "$(systemctl is-active "$1" || true)" = active ]; }
# 값 하나만 꺼낸다. 다른 환경 변수는 출력하지 않는다.
env_of() { sudo cat "/proc/$(pid "$1")/environ" | tr '\0' '\n' | sed -n "s/^$2=//p"; }
# 소스 폴더의 주인(root일 수 있다)은 git과 파일 복사만 한다. 패키지 코드는 BUILDER만 실행한다.
# umask는 sudo 안에서 정한다. 서비스 계정이 새 파일을 읽을 수 있어야 한다.
as() { sudo -u "$1" -H sh -c 'umask 022; shift; exec "$@"' sh "$@"; }
own() { as "$OWNER" "$@"; }
build() { as "$BUILDER" "$@"; }
at() { build sh -c 'cd "$0" && exec "$@"' "$@"; }
head_of() { own git -C "$DIR" rev-parse HEAD; }
unchanged() { [ -z "$(own git -C "$DIR" status --porcelain --untracked-files=no --ignore-submodules=all)" ]; }
# 설치와 빌드로 생기는 것 전부: 모든 node_modules와 판매자 라이브러리
PARTS='cd "$0" && find . \( -path ./.git -o -path ./contracts \) -prune -o \( -name node_modules -o -path ./packages/seller/dist \) -prune -print0'
# 계정 폴더
listed() { as "$1" sh -c "$PARTS" "$2" | sort -z; }
same_parts() { [ "$(listed "$1" "$2" | sha256sum)" = "$(listed "$OWNER" "$3" | sha256sum)" ] || die "$3 로 옮긴 폴더 목록이 $2 와 다릅니다"; }
# 원본 대상. 내용을 복사하지 않고 하드 링크를 만들어 몇 초면 끝난다. 두 폴더 모두 소스 주인의 것이다.
link_parts() {
    own sh -c "$PARTS"' | xargs -0 cp -al --parents -t "$1"' "$1" "$2"
    same_parts "$OWNER" "$1" "$2"
}
# 소스 폴더에서 실행 중인 프로세스와 그 유닛
users_of() { sudo sh -c 'for p in /proc/[0-9]*; do d=$(readlink "$p/cwd") || continue; case "$d/" in "$0"/*) echo "$(cat "$p/comm")  $(sed -n "s/^0:://p" "$p/cgroup")";; esac; done 2>/dev/null' "$DIR" | sort -u; }
# 이전과 이번 버전은 같은 판매자 SDK를 쓸 수 있다. 각 스테이지가 만든 번들 자체를 대조한다.
sdk_hash() { own sha256sum "$1/packages/seller/dist/index.js" | cut -d' ' -f1; }
built_for() {
    local want; want=$(own cat "$STAGE/${2:0:7}.sha256")
    [ -n "$want" ] && [ "$(sdk_hash "$1")" = "$want" ] || die "$1 판매자 SDK와 ${2:0:7}의 체크섬이 다릅니다"
}
public_ok() { curl -fsS -m 10 "$PUBLIC_FAC/health" 2>/dev/null | grep -q '"ok":true'; }
restarts() { systemctl show -p NRestarts --value "$1"; }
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
load() {
    [ -f "$STATE" ] || die "먼저 check를 실행하세요"; . "$STATE"
    OWNER=$(sudo stat -c %U "$DIR/.git"); STAGE=$(dirname "$DIR")/mapae-upgrade-${NEW:0:12}
}
# 바꿀 버전. 서비스를 멈추기 전에, 전환이 실패할 이유가 없는지 먼저 본다.
ready() {
    own test -f "$STAGE/ready" || die "먼저 prepare를 끝내세요"
    own test -w "$DIR/.git" -a -w "$DIR/packages/seller" || die "$OWNER 계정이 $DIR 에 쓸 수 없습니다"
    [ -f "$STATE.switching" ] || unchanged || die "고친 파일이 있습니다. git status로 이유를 확인하세요"
    built_for "$STAGE/${1:0:7}" "$1"
}

check() {
    NEW=${1:-}
    [[ "$NEW" =~ ^[0-9a-f]{40}$ ]] || die "check 뒤에 검증한 main 커밋 전체 40자리를 지정하세요"
    [ ! -f "$STATE.switching" ] || die "직전 전환을 먼저 마무리하세요"
    say "네 서비스"
    local u p dir bun v first=""
    for u in "$FAC" "$SEL" "$REV" "$BOOT"; do
        p=$(pid "$u"); dir=$(sudo readlink "/proc/$p/cwd"); bun=$(sudo readlink "/proc/$p/exe")
        case "$bun" in *"(deleted)") die "$u 가 켜진 뒤 Bun이 교체됐습니다. Bun 변경은 따로 진행하세요";; */bun) ;; *) die "$u 의 실행 파일이 bun이 아닙니다: $bun";; esac
        v=$("$bun" --version 2>/dev/null || sudo -u "$(sudo stat -c %U "$bun")" "$bun" --version)
        printf '1.4.5\n%s\n' "$v" | sort -VC || die "$u 의 Bun이 $v 입니다. 1.4.5로 먼저 올리세요(현재 소스 그대로, 별도 작업)"
        while [ "$dir" != / ] && ! sudo test -e "$dir/.git"; do dir=$(dirname "$dir"); done
        [ "$dir" != / ] || die "$u 의 Git 폴더를 찾지 못했습니다"
        [ -z "$first" ] && first=$dir; [ "$dir" = "$first" ] || die "$u 만 다른 폴더($dir)를 씁니다"
        ! sudo cat "/proc/$p/cmdline" | tr '\0' '\n' | grep -qx -- --hot || die "$u 가 --hot으로 실행 중입니다. 소스를 바꾸면 실행 중에 코드가 바뀝니다"
        echo "$u  계정 $(systemctl show -p User --value "$u")  Bun $v"
        systemctl show -p Requires,Wants,BindsTo,PartOf,TriggeredBy "$u" | grep -i mapae | sed 's/^/    /' || true
    done
    DIR=$first; OWNER=$(sudo stat -c %U "$DIR/.git"); BUN=$bun
    build "$BUN" --version >/dev/null || die "$BUILDER 계정이 $BUN 을 실행하지 못합니다"
    LC_ALL=C sudo -l -U "$BUILDER" | grep -q 'not allowed' || echo "주의: $BUILDER 에 sudo 권한이 있으면 패키지 코드가 root 권한을 얻을 수 있습니다. 권한 없는 계정을 쓰세요"

    say "소스: $DIR (주인 $OWNER, 설치와 빌드는 $BUILDER)"
    OLD=$(head_of)
    own git -C "$DIR" diff --quiet "$BASE" "$OLD" -- apps packages deployments bun.lock package.json || die "운영 코드가 c1643b4 기준과 달라 확인이 필요합니다"
    [ "${OLD:0:7}" != "${NEW:0:7}" ] || die "두 버전을 구분할 수 없습니다"
    [ -z "$(sudo find "$DIR/.git" ! -user "$OWNER" -print -quit)" ] || die "$DIR/.git 안에 $OWNER 것이 아닌 파일이 있습니다. sudo chown -R $OWNER: $DIR/.git 후 다시 실행하세요"
    unchanged || die "고친 파일이 있습니다. git status로 이유를 확인하세요"
    echo "기존 $OLD, 대상 $NEW, 고친 파일 없음"

    say "상태"
    healthy "$FAC_PORT" || die "정산 /health 실패(포트 $FAC_PORT)"; healthy "$SEL_PORT" || die "판매자 /health 실패(포트 $SEL_PORT)"
    healthy "$REV_PORT" || die "회수 /health 실패(포트 $REV_PORT)"; healthy "$BOOT_PORT" || die "계정 생성 /health 실패(포트 $BOOT_PORT)"
    echo "네 서비스 모두 정상"
    public_ok && echo "공개 정산 주소 정상" || echo "주의: 이 서버에서 $PUBLIC_FAC/health 가 응답하지 않습니다. 교체 전에 터널을 확인하세요"
    echo "판매자의 FACILITATOR_URL: $(env_of "$SEL" FACILITATOR_URL | sed -E 's#(https?://[^/?\# ]+).*#\1#' | grep . || echo '환경에 없음(코드 기본값 127.0.0.1:8081)')"
    local n; n=$(unresolved); echo "미확정 결제 ID: $n (5000 이상이면 되돌릴 수 없음)"; [ "$n" -lt 5000 ] || die "되돌리기가 막힌 상태입니다"
    echo "결제 결과를 못 받은 외출: $(paused)"
    df -h "$DATA" "$DIR" | sed 's/^/    /'

    say "같은 소스를 쓰는 다른 프로세스와 타이머 (EXTRA에 넣을 것)"
    users_of
    systemctl list-timers --all --no-pager
    echo; echo "EXTRA 현재 값: ${EXTRA:-(비어 있음)}"
    # 모두 통과했을 때만 적는다. 새 버전에서 다시 실행해도 되돌리기에 쓸 값이 남는다.
    printf 'DIR=%q\nBUN=%q\nOLD=%q\nNEW=%q\n' "$DIR" "$BUN" "$OLD" "$NEW" > "$STATE"
}

prepare() {
    load; say "새 버전을 별도 폴더에서 준비 (서비스는 계속 실행)"
    [ "$(head_of)" = "$OLD" ] && [ ! -f "$STATE.switching" ] || die "소스가 준비한 버전과 다릅니다. 준비는 교체 전에만 할 수 있습니다"
    ! own test -e "$STAGE" || die "$STAGE 폴더가 이미 있습니다. 되돌리기 자료를 덮어쓰지 않습니다"
    own git -C "$DIR" fetch --no-recurse-submodules origin
    own git -C "$DIR" merge-base --is-ancestor "$NEW" origin/main || die "배포 대상이 origin/main 이력에 없습니다"
    own git -C "$DIR" merge-base --is-ancestor "$OLD" "$NEW" || die "기존 커밋 이후 버전이 아닙니다"
    sudo test -d "$PREP/.git" || { sudo install -d -o "$BUILDER" "$PREP"; build git clone -q "$REPO" "$PREP"; }
    [ "$(sudo stat -c %U "$PREP/.git")" = "$BUILDER" ] || die "$PREP 의 주인이 $BUILDER 가 아닙니다. 지우고 다시 실행하세요"
    build git -C "$PREP" fetch --no-recurse-submodules origin
    [ -z "$(build git -C "$PREP" status --porcelain --ignore-submodules=all)" ] || die "준비 폴더에 다른 변경이 있습니다"
    build git -C "$PREP" checkout -q --detach "$NEW"
    at "$PREP" "$BUN" install --frozen-lockfile
    at "$PREP" "$BUN" run build:seller

    say "네 서비스의 GIWA QuickNode 주소, 블록, Multicall3, 정산 시뮬레이션 확인"
    local u
    for u in "$FAC" "$SEL" "$REV" "$BOOT"; do
        echo "$u"
        env_of "$u" GIWA_SEPOLIA_RPC_URL | build sh -c 'IFS= read -r GIWA_SEPOLIA_RPC_URL && export GIWA_SEPOLIA_RPC_URL && cd "$0" && exec "$1" --no-env-file scripts/ops/quicknode.ts' \
            "$PREP" "$BUN" || die "$u 의 GIWA_SEPOLIA_RPC_URL을 확인하세요. 아직 서비스는 바꾸지 않았습니다"
    done

    say "교체와 되돌리기에 쓸 파일을 $STAGE 에 모으기"
    local need free; need=$(sudo du -sk "$PREP" | cut -f1); free=$(df -Pk "$(dirname "$STAGE")" | awk 'NR==2 {print $4}')
    [ "$free" -gt $((need + 512000)) ] || die "$(dirname "$STAGE") 에 $((need / 1024 + 500))MB가 필요합니다"
    sudo install -d -o "$OWNER" -m 755 "$STAGE" "$STAGE/${OLD:0:7}" "$STAGE/${NEW:0:7}"
    sdk_hash "$DIR" | own tee "$STAGE/${OLD:0:7}.sha256" >/dev/null
    build sha256sum "$PREP/packages/seller/dist/index.js" | cut -d' ' -f1 | own tee "$STAGE/${NEW:0:7}.sha256" >/dev/null
    link_parts "$DIR" "$STAGE/${OLD:0:7}"; built_for "$STAGE/${OLD:0:7}" "$OLD"
    # PREP은 BUILDER가 쓸 수 있는 폴더라 BUILDER만 읽는다. 소스 주인은 묶음을 받아 풀기만 한다.
    build sh -c "$PARTS"' | tar -c --null -T -' "$PREP" | own tar -x --no-same-owner --no-same-permissions -C "$STAGE/${NEW:0:7}"
    own chmod -R a+rX,go-w,u-s,g-s "$STAGE/${NEW:0:7}"
    same_parts "$BUILDER" "$PREP" "$STAGE/${NEW:0:7}"; built_for "$STAGE/${NEW:0:7}" "$NEW"
    local gone; gone=$(comm -z -23 <(listed "$OWNER" "$DIR") <(listed "$OWNER" "$STAGE/${NEW:0:7}") | tr '\0' '\n')
    [ -z "$gone" ] || printf '새 버전에 없어서 교체하면 빠지는 패키지 폴더입니다(되돌리면 복구). 백업 같은 다른 작업이 쓰는지 확인하세요\n%s\n' "$gone"
    own touch "$STAGE/ready"; echo "두 버전 모두 준비됨"
    say "준비 완료. 기존 백업을 한 번 실행하고 GCS에 네 파일이 올라간 것을 확인한 다음 stop으로 넘어가세요"
}

stop() {
    load; if [ "${1:-}" = rollback ]; then ready "$OLD"; else
        [ "$(head_of)" = "$OLD" ] || die "기존 커밋과 다릅니다: $(head_of)"; ready "$NEW"
    fi
    [ -n "$EXTRA" ] || die "EXTRA가 비어 있습니다. 백업 타이머를 넣으세요. 정말 없으면 EXTRA=none"
    local u open=0
    for u in $(users_of | sed -n 's#^bun .*/##p' | sort -u); do
        case " $FAC $SEL $REV $BOOT $EXTRA ${EXTRA//.timer/.service} " in *" $u "*|*" ${u%.service} "*) ;; *) die "$u 도 이 소스로 실행 중입니다. EXTRA에 넣으세요";; esac
    done
    if [ "${1:-}" != rollback ]; then
        local need free; need=$(sudo du -sk "$DATA" | cut -f1); free=$(df -Pk "$DATA" | awk 'NR==2 {print $4}')
        [ "$free" -gt $((need * 2 + 102400)) ] || die "복사본을 둘 공간이 부족합니다"
    fi
    trap 'echo "서비스가 멈춰 있을 수 있습니다. 지금 소스 그대로 다시 켜려면: bash $0 start" >&2' EXIT

    say "멈추기: 타이머, 판매자, 정산, 회수, 계정 생성 순서"
    if [ "$EXTRA" != none ]; then for u in $EXTRA; do sudo systemctl stop "$u"; done; fi
    sudo systemctl stop "$SEL"
    if active "$FAC"; then
        for _ in $(seq 1 60); do
            open=$(q "$FAC_DB" "SELECT COUNT(*) FROM settlement_intents WHERE terminal_event_id IS NULL")
            [ "$open" = 0 ] && break; echo "처리 중인 결제 $open 건, 기다립니다"; sleep 5
        done
        if [ "$open" != 0 ] && [ "${1:-}" != rollback ]; then
            start_one "$SEL" "$SEL_PORT"; start_extra; trap - EXIT; die "5분이 지나도 처리 중인 결제가 있어 판매자를 다시 켰습니다. 소스는 그대로입니다"
        fi
    fi
    for u in "$FAC" "$REV" "$BOOT"; do sudo systemctl stop "$u"; done
    all_stopped
    [ -z "$(sudo sh -c 'find /proc/[0-9]*/fd -lname "$0/*" 2>/dev/null || true' "$DATA")" ] || die "아직 DB를 열고 있는 프로세스가 있습니다. 다시 켠 뒤 EXTRA를 확인하세요"
    trap - EXIT
    [ "${1:-}" != rollback ] || return 0   # 복사본은 교체 전에 이미 만들었다

    local copy; copy=$(dirname "$DATA")/cold-copies/$(date -u +%Y%m%dT%H%M%SZ)
    sudo install -d -m 700 "$(dirname "$copy")" "$copy"; sudo cp -a "$DATA/." "$copy/" || die "DB 복사에 실패했습니다. 지금 소스 그대로 다시 켜려면: bash $0 start"
    echo "멈춘 상태의 복사본: $copy (서명된 결제 정보가 있으니 밖으로 옮기지 마세요)"
}

all_stopped() {
    local u; for u in "$FAC" "$SEL" "$REV" "$BOOT"; do ! active "$u" || die "$u 가 아직 실행 중입니다"; done
}

switch() {
    load; all_stopped; ready "$1"
    say "소스 전환: ${1:0:7}"
    local force=; [ ! -f "$STATE.switching" ] || force=-f   # 중간에 끊긴 전환을 이어서 할 때만
    touch "$STATE.switching"
    AGAIN=switch; [ "$1" = "$NEW" ] || AGAIN=rollback
    trap 'echo; echo "전환이 끝나지 않았습니다. 이어서 하려면: bash $0 $AGAIN (이전 버전으로 되돌리기는 rollback)" >&2' EXIT
    own git -C "$DIR" checkout -q $force --detach "$1"
    own sh -c "$PARTS"' | xargs -0 -r rm -rf --' "$DIR"
    link_parts "$STAGE/${1:0:7}" "$DIR"; built_for "$DIR" "$1"
    [ "$(head_of)" = "$1" ] || die "교체한 소스 버전이 다릅니다"
    trap - EXIT; rm "$STATE.switching"
    echo "소스, 패키지, 판매자 라이브러리 모두 ${1:0:7}"
}

start_one() {
    local since n; since=$(date '+%F %T')
    sudo systemctl reset-failed "$1" 2>/dev/null || true   # 예전 재시작 횟수도 지운다
    active "$1" || sudo systemctl start "$1"
    for _ in $(seq 1 60); do healthy "$2" && break; sleep 2; done
    n=$(restarts "$1"); sleep 3
    if ! healthy "$2" || [ "$(restarts "$1")" != "$n" ]; then
        logs "$1" "$since" | tail -20; die "$1 이 정상으로 켜지지 않았습니다. 되돌리려면: bash $0 rollback"
    fi
    echo "$1 정상$([ "$n" = 0 ] || echo " (켜지는 동안 $n번 다시 시작함)")"
    [ "$1" != "$FAC" ] || logs "$1" "$since" | grep -E '^ +(budget|payer|address|sellers|rate) ' || true
}

start_extra() { local u; [ "$EXTRA" = none ] || for u in $EXTRA; do sudo systemctl start "$u"; echo "$u 다시 켬"; done; }

start() {
    load; [ ! -f "$STATE.switching" ] || die "소스 전환이 끝나지 않았습니다. bash $0 switch 또는 bash $0 rollback 을 실행하세요"
    say "켜기: 정산, 판매자, 회수, 계정 생성, 타이머 순서 (소스 $(head_of | cut -c1-7))"
    start_one "$FAC" "$FAC_PORT"
    start_one "$SEL" "$SEL_PORT"; start_one "$REV" "$REV_PORT"; start_one "$BOOT" "$BOOT_PORT"
    start_extra
    local ok=; for _ in $(seq 1 10); do public_ok && ok=1 && break; sleep 3; done
    [ -n "$ok" ] && echo "공개 정산 주소 정상" || echo "주의: 서비스는 모두 켜졌지만 $PUBLIC_FAC/health 가 응답하지 않습니다. 터널을 확인하세요"
    say "결과"
    systemctl show -p Id,ActiveState,ActiveEnterTimestamp,NRestarts "$FAC" "$SEL" "$REV" "$BOOT"
    echo "커밋 $(head_of)"
    if [ "$(head_of)" = "$NEW" ]; then
        echo "배포된 소스와 판매자 티켓 조회 경로 확인"
        own grep -Fq 'app.post("/ticket"' "$DIR/apps/delegated-seller/marketplace/routes.ts" || die "판매자 티켓 조회 경로가 없습니다"
    fi
    echo "미확정 결제 ID $(unresolved), 결제 결과를 못 받은 외출 $(paused)"
}

rollback() {
    load; [ "$(unresolved)" -lt 5000 ] || die "미확정 결제 ID가 5000 이상이라 이전 버전은 새 결제를 모두 거절합니다. 되돌리지 말고 새 버전에서 고치세요"
    stop rollback; switch "$OLD"; start
}

for u in "$FAC" "$SEL" "$REV" "$BOOT"; do [ -n "$u" ] || die "파일 위쪽의 유닛 이름을 채우세요"; done
[ -n "$BUILDER" ] && [ "$(id -u "$BUILDER")" != 0 ] || die "파일 위쪽의 BUILDER에 root가 아닌 계정을 적으세요"
[ -n "$DATA" ] || die "파일 위쪽의 DATA를 채우세요"
# SSH가 끊긴 뒤에도 앞의 실행이 남아 있을 수 있다. 둘이 함께 서비스를 켜고 끄면 안 된다.
exec 9>"$STATE.lock"; flock -n 9 || die "다른 셸에서 이 스크립트가 아직 실행 중입니다. 끝난 뒤 다시 실행하세요"
case "${1:-}" in
    check) check "${2:-}";;
    prepare|stop|start|rollback) "$1";;
    switch) switch "$NEW";;
    *) echo "사용법: bash $0 check <SHA> | prepare | stop | switch | start | rollback"; exit 2;;
esac
