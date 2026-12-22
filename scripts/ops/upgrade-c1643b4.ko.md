# Mapae 백엔드 VM 배포 (d4ab192 → c1643b4)

대상은 백엔드 VM의 정산, 판매자, 권한 회수, 계정 생성 서비스입니다. 환경 변수 추가와 DB 마이그레이션은 없습니다.

**VM의 저장소 폴더에서 `git pull`을 하지 마세요.** 서비스가 도는 중에 소스가 바뀝니다. 스크립트만 저장소 폴더 밖으로 받으면, 새 버전 코드는 스크립트가 GitHub에서 받아 옵니다.

```sh
cd ~ && curl -fsSLo upgrade.sh https://raw.githubusercontent.com/kooroot/Mapae/main/scripts/ops/upgrade-c1643b4.sh
```

한 단계씩 실행합니다. 각 단계는 문제가 있으면 `중단:`과 이유를 출력합니다. 중단되면 다음 단계로 넘어가지 마세요.

## 1. 준비 (서비스는 계속 실행됩니다)

1. `upgrade.sh` 위쪽에 systemd 유닛 이름 네 개와 DB 폴더(`DATA`)를 적습니다. 포트가 기본값과 다르면 함께 고칩니다.
2. `bash upgrade.sh check`
   - 마지막에 나오는 프로세스와 타이머 목록을 보고, 같은 소스나 DB를 쓰는 것을 `EXTRA`에 적습니다. **매시간 백업 타이머를 꼭 넣으세요.** faucet이나 지표 수집기가 있으면 함께 넣습니다.
3. `bash upgrade.sh prepare`
   - 새 버전을 `/srv/mapae-prep`에 미리 설치하고, 정산 서버의 RPC가 새 버전에 필요한 기능을 주는지 시험합니다. 여유 공간이 약 3GB 필요합니다.
   - `PASS` 두 줄이 모두 나와야 합니다. 하나라도 `FAIL`이면 배포하지 마세요. 새 정산 서버가 켜지지 않습니다.
4. 기존 백업 작업을 한 번 실행하고 GCS에 네 파일이 올라간 것을 확인합니다.

## 2. 교체 (결제가 없는 시간에)

```sh
bash upgrade.sh stop && bash upgrade.sh switch && bash upgrade.sh start
```

- `stop`은 처리 중인 결제가 0건이 될 때까지 최대 5분 기다립니다. 0건이 안 되면 판매자를 다시 켜고 중단합니다. 멈춘 다음에는 DB 폴더를 통째로 복사해 둡니다.
- 정산 서버가 켜지는 데 약 30초 걸릴 수 있습니다. 그동안 결제는 안 됩니다.
- 이 시간에 외부 감시 알림이 오는 것은 정상입니다.

정상이면 정산 로그가 이렇게 나옵니다.

```text
budget  500000000000000 wei/day
address 250000000000000 wei/day per IP
sellers no partition
rate    600/hour per IP
```

마지막에는 `커밋 c1643b4…`와 `회수 서버: 새 가스 한도 적용됨`이 나옵니다.

## 3. 되돌리기

```sh
bash upgrade.sh rollback
```

소스만 d4ab192로 되돌리고 DB는 그대로 둡니다. **백업으로 DB를 덮어쓰지 마세요.** 배포 뒤에 들어온 결제 기록이 사라집니다.
미확정 결제 ID가 5,000개 이상이면 이전 버전이 새 결제를 모두 거절하므로 스크립트가 되돌리기를 막습니다.

## 하지 말 것

- `systemctl cat`이나 환경 파일 출력, 가리지 않은 정산 로그를 밖으로 보내기. 키와 RPC 주소가 들어 있을 수 있습니다.
- `git clean -x`, `bun install --production`, root로 git이나 bun 실행.
- 멈춘 DB를 `sqlite3`로 열기, 서비스를 손으로 `bun run index.ts` 하기.
- `RELAYER_RESERVED_SELLERS` 설정이나 `FACILITATOR_URL` 변경을 이번 배포에 섞기.

## 배포 뒤

- 10분 뒤 `결제 결과를 못 받은 외출` 수를 배포 전과 비교합니다. 새 버전이 오래된 건을 자동으로 정리하므로 줄어드는 것이 정상입니다. 외출은 재시작 후 2분쯤 멈춰 보일 수 있습니다.
- 공유 카드를 하나 열어 그림이 나오는지 봅니다.
- 며칠 문제가 없으면 `/srv/mapae-prep`과 DB 폴더 옆의 `cold-copies`를 지웁니다. 복사본에는 서명된 결제 정보가 있습니다.
