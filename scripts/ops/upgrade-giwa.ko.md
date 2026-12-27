# 운영 Mac mini에서 GIWA QuickNode와 주문 복구 반영하기

운영 Mac mini에서 서비스별로 실제 트래픽이 가는 프로젝트, 리전, 리비전과 원장 저장 위치를 확인합니다. Cloudflare의 비밀값은 GCP로 전달되지 않습니다. 판매자 원장의 기존 티켓을 다시 받으려면 판매자 배포까지 필요합니다. 이미 보관된 결과 조회와 정산 확인은 웹에서 먼저 사용할 수 있습니다.

## Cloud Run

1. 기존 운영 프로젝트·리전을 `PROJECT`, `REGION`에, 실제 서비스 이름을 `SERVICE`에 지정합니다. 아래 값 중 기존 트래픽 대상과 비율을 기록합니다. 설정 전체나 환경 변수 값은 출력하지 않습니다.

```bash
gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" \
  --format='yaml(status.traffic,status.latestReadyRevisionName,spec.template.spec.containers.image)'
```

2. 기존 배포 경로로 보고서에 적힌 커밋을 빌드하고, 서비스별 이미지 다이제스트를 `IMAGE`에 지정합니다. 판매자 SDK도 같은 커밋으로 빌드합니다. 활성 원장을 백업하고 새 리비전이 같은 영구 저장소를 사용하는지 확인합니다. SQLite나 서명 대기열이 있는 서비스는 기존 단일 작성자 전환 절차로만 교체합니다. 새 인스턴스가 시작되면서 잔여 결제를 처리할 수 있습니다. 별도 테스트 인스턴스를 띄우지 마세요.
3. 기존 Secret Manager에서 GIWA Sepolia QuickNode HTTPS 주소를 관리합니다. 서비스 계정의 읽기 권한과 고정 버전 번호를 확인합니다. 운영 Mac mini의 비밀 주입 환경에서 해당 값만 `GIWA_SEPOLIA_RPC_URL`로 전달한 후 같은 커밋에서 `bun --no-env-file scripts/ops/quicknode.ts`를 실행합니다. `PASS QuickNode GIWA 91342`와 최신·안전 블록, Multicall3, 시뮬레이션을 확인합니다. 비밀값을 명령행에 쓰지 않습니다.
4. 기존 배포 설정에서 이미지와 `GIWA_SEPOLIA_RPC_URL`의 비밀 참조만 변경합니다. 아래는 단일 컨테이너 서비스에 적용할 예입니다. `SECRET`은 Secret Manager 이름이고 `VERSION`은 숫자입니다. 기존 일반 환경 변수와 이름이 충돌하면 배포 설정에서 해당 변수만 비밀 참조로 바꿉니다. 서비스 토큰과 기존 원장은 유지합니다.

```bash
gcloud run services update "$SERVICE" --project="$PROJECT" --region="$REGION" \
  --image="$IMAGE" --update-secrets="GIWA_SEPOLIA_RPC_URL=$SECRET:$VERSION"
```

5. 정산·판매자·권한 회수·계정 생성, 운영 중인 파우셋·지표 수집기·결제 스케줄러 각각을 확인합니다. Cloud Run Job은 해당 작업의 기존 배포 설정에서 변경합니다. 위 조회를 반복해 실제 트래픽이 새 리비전에 도달하는지 확인하고 각 서비스의 상태 및 아래의 본인 티켓 복구를 검증합니다. 실패하면 단일 작성자 조건을 지키면서 기록한 트래픽 배분과 이전 리비전으로 복구합니다. 결제와 주문 DB를 과거 사본으로 덮어쓰지 않습니다.

참고 자료는 [Cloud Run 비밀 설정](https://docs.cloud.google.com/run/docs/configuring/services/secrets), [서비스 변경](https://docs.cloud.google.com/sdk/gcloud/reference/run/services/update), [트래픽과 롤백](https://docs.cloud.google.com/run/docs/rollouts-rollbacks-traffic-migration)입니다. Cloud Run에는 아래 VM 스크립트를 실행하지 않습니다.

## GCP VM에서 systemd로 관리하는 경우

운영 Mac mini의 기존 관리 접속으로 **GCP VM에 들어간 뒤** 실행합니다. 정산·판매자·회수·계정 생성이 같은 Git 체크아웃을 쓰는 systemd 환경을 대상으로 합니다. 서비스 코드 기준 버전은 `c1643b4`입니다. 이후 운영 구성이 달라졌으면 이 스크립트로 교체하지 마세요. 실행 중인 저장소에서는 `git pull`이나 `bun install`을 하지 않습니다.

### 1. 중단 없이 준비하기

1. 배포 보고의 커밋 전체 40자리를 `RELEASE`에 지정합니다. VM의 서비스 폴더 밖에서 받습니다.
2. 스크립트 상단에 기존 유닛 이름 네 개, 일반 빌드 계정 `BUILDER`, DB 상위 폴더 `DATA`와 실제 포트를 적습니다. 기존 운영 계정과 디렉터리 소유권을 유지합니다.
3. 각 유닛의 기존 비밀값 관리 경로에서 `GIWA_SEPOLIA_RPC_URL`을 확인합니다. 경로에 토큰이 있는 GIWA Sepolia QuickNode HTTPS 주소가 필요합니다. 파우셋 백엔드와 지표 수집기(매시·매일), 별도 결제 스케줄러를 돌리면 해당 프로세스에도 설정합니다. **Cloudflare 비밀값은 VM으로 전달되지 않습니다.** 비밀값을 명령행이나 로그에 붙여 넣지 마세요.

```bash
cd "$HOME"
read -r -p "검증한 main 커밋 40자리 " RELEASE
curl -fsSL "https://raw.githubusercontent.com/kooroot/Mapae/$RELEASE/scripts/ops/upgrade-giwa.sh" -o upgrade-giwa.sh
bash -n upgrade-giwa.sh
# 기존 서비스 이름, 빌드 계정, DB 위치와 포트를 파일 상단에 입력합니다.
bash upgrade-giwa.sh check "$RELEASE"
```

`check`에서 나온 목록을 보고 같은 소스나 DB를 쓰는 타이머와 서비스를 `EXTRA`에 적습니다. 매시간 백업 타이머와 실행 중인 수집기, 파우셋도 확인합니다. 백업을 실행해 GCS에 네 파일이 있는지 확인합니다. 같은 셸 계정으로 다음 단계를 실행합니다.

```bash
bash upgrade-giwa.sh prepare
```

- 별도 폴더 `/srv/mapae-prep-giwa`에 지정한 커밋을 설치합니다. 소스 주인은 Git과 파일 복사만 하고 설치와 검증은 일반 계정이 수행합니다.
- 네 프로세스에서 각각 RPC 주소 하나만 표준 입력으로 넘겨 체인 ID 91342, 최신·safe 블록, Multicall3, 정산용 `eth_simulateV1`을 점검합니다. 서명이나 자금 이동은 없습니다. 각 유닛에 `PASS QuickNode GIWA`가 나와야 합니다.
- 준비 중 실패하면 운영 소스와 데이터는 그대로입니다. 실행 중인 유닛에 주소가 없거나 공개 노드라면 기존 비밀 설정을 수정하고 해당 서비스의 안전한 재시작 절차를 거쳐 다시 준비합니다. 실서비스의 환경 전체를 출력하지 마세요.
- 이전 버전과 새 버전의 패키지 및 판매자 SDK가 소스 폴더 옆에 준비됩니다. 디스크 여유와 백업 위치를 확인합니다.

### 2. 교체와 확인

```bash
bash upgrade-giwa.sh stop && bash upgrade-giwa.sh switch && bash upgrade-giwa.sh start
```

새 주문을 받는 판매자가 먼저 멈추고 처리 중인 결제를 기다립니다. 모든 서비스가 멈추면 DB를 복사한 뒤 소스와 패키지를 함께 바꿉니다. 중단되면 화면에 나온 단계를 같은 계정으로 이어서 실행합니다.

- 네 서비스의 `/health`, 자동 재시작 횟수, 출력된 커밋을 확인합니다. 타이머가 다시 돌고 매시·매일 수집이 이어지는지도 확인합니다.
- 기존 주문의 본인 지갑으로 마켓의 **내 주문**을 열어 정산이 확인된 호스팅 티켓을 다시 받습니다. 판매자 `POST /marketplace/ticket`은 이미 발급된 티켓만 조회합니다. 결제나 새 서명 요청이 나타나면 중단합니다. VM 반영 전에도 저장된 결과 조회는 가능하지만 판매자 원장 재조회는 이 배포가 필요합니다.
- 수호신 이미지와 권한 조회를 확인합니다. 결제 복구 대기 건수가 늘지 않는지 10분 뒤 다시 봅니다. 서명된 결제 정보가 담긴 DB 사본은 외부에 공유하지 않습니다.

### 3. 되돌리기

```bash
bash upgrade-giwa.sh rollback
```

교체 전 소스와 패키지를 복구하고 현재 DB는 유지합니다. 배포 이후의 주문을 보존하려면 백업으로 DB를 덮어쓰지 마세요. 별도로 변경한 서비스 환경과 Cloudflare 버전은 이 명령의 대상이 아닙니다. 기존 버전이 미확정 결제 식별자 5,000개 이상을 처리할 수 없는 경우 스크립트는 전환을 막습니다.
