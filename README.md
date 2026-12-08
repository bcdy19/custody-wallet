# custody-wallet

거래소·커스터디 방식의 EVM 지갑 서비스입니다. 사용자별 입금 주소 발급, 입금 감지, 재무 Safe로의 스윕, 정책 검사를 거친 출금을 Safe 2-of-3 멀티시그 서명으로 실행합니다.

![개요](docs/images/overview.png)

## 흐름

```mermaid
flowchart LR
  U[사용자] -- 입금 --> D[입금 주소<br/>HD 파생 EOA]
  S[스캐너] -- 블록·Transfer 로그 --> D
  S -- 확정 깊이 도달 --> L[(원장)]
  G[가스 지갑] -- 토큰 스윕용 ETH --> D
  D -- 스윕 --> T[재무 Safe<br/>2-of-3]
  R[출금 요청] -- 정책 검사 --> Q[Safe 대기열]
  O[소유자 서명 2개] --> Q
  Q -- execTransaction<br/>가스 지갑이 전송 --> T
  T -- 출금 --> X[받는 주소]
```

1. 계정을 만들면 `m/44'/60'/0'/0/i` 주소를 하나 발급합니다. API 서버는 xpub만 가지고 있고, 개인키는 워커만 가집니다. 인덱스는 계정 생성과 같은 DB 트랜잭션에서 올라가므로 빈칸이 생기지 않습니다.
2. 스캐너는 블록을 하나씩 읽습니다. 새 블록의 부모 해시가 저장된 해시와 다르면 공통 조상까지 되감습니다. 블록 안의 ETH 전송과 등록된 토큰의 Transfer 로그 중 받는 주소가 입금 주소인 것을 `pending`으로 기록합니다.
3. 확정 깊이(기본 3블록)에 이르면 원장에 기록합니다. 깊이는 RPC의 최신 블록이 아니라, 부모 해시를 확인하며 읽은 마지막 블록을 기준으로 셉니다.
4. 원장에 잡힌 금액이 최소 금액을 넘으면 재무 Safe로 옮깁니다. 토큰이면 가스 지갑이 먼저 ETH를 보냅니다. 서명한 트랜잭션은 DB에 저장한 뒤 보내고, 영수증이 없으면 같은 바이트를 다시 보냅니다.
5. 출금 요청은 정책을 통과하면 금액을 묶고 Safe 트랜잭션을 만들어 논스를 줍니다. 소유자 2명이 EIP-712로 서명하면 워커가 Safe의 현재 논스 차례에 `execTransaction`을 보냅니다.

## 출금 정책

요청마다 아래 규칙을 모두 돌리고 결과를 출금 기록에 남깁니다. 실패가 하나라도 있으면 거절(묶지 않음), 검토 표시만 있으면 검토 대기(묶음), 나머지는 Safe 대기열로 갑니다. 같은 계정의 요청은 계정 행을 잠그고 처리하므로 동시에 들어온 요청도 서로의 묶음과 1일 사용량을 봅니다.

| 규칙 | 기준 | 결과 |
| --- | --- | --- |
| 원화 시세 | 자산에 원화 시세가 있음 | 실패 |
| 잔고 | 묶이지 않은 고객 잔고 ≥ 금액 | 실패 |
| 내부 주소 | 받는 주소가 입금 주소·재무 Safe·가스 지갑이 아님 | 실패 |
| 주소록 | 계정의 출금 주소록에 있음 | 실패 |
| 등록 후 대기 | 주소록 등록 뒤 `cooldownSec` 지남(기본 86,400초) | 실패 |
| 제재 목록 | `sanctioned_addresses`에 없음 | 실패 |
| 1회 한도 | 원화 금액 ≤ 1회 한도(기본 1,000만 원) | 실패 |
| 1일 한도 | 최근 24시간 묶음·완료 금액 + 이번 금액 ≤ 1일 한도(기본 3,000만 원) | 실패 |
| 트래블룰 | 100만 원 이상이면 주소록 항목에 수취인 이름과 지갑 유형(VASP면 VASP 이름) | 실패 |
| 분할 출금 | 탐지 기간 안의 100만 원 미만 출금이 이번 것까지 3건 이상이고 합이 100만 원 이상 | 검토 |

원화 금액은 올림으로 계산합니다. 한도·기준은 `PUT /v1/policy`로 바꾸고, 바꿀 때마다 정책 버전이 오르며 출금마다 검사한 버전을 남깁니다. 트래블룰 대상 출금에는 송신인(계정 외부 ID)과 수취인 정보를 출금 기록에 복사해 둡니다. VASP 사이 정보 전송은 하지 않습니다.

제재 목록은 OFAC SDN 목록의 `sdn.csv`에서 `Digital Currency Address - <티커> 0x...` 형식의 주소를 모두 가져옵니다. EVM 체인은 주소 형식이 같아서 티커와 관계없이 넣습니다. 파일은 https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN.CSV 에서 받습니다.

## Safe 대기열

Safe 서명은 논스에 묶입니다. 그래서 한 번 나눠 준 논스는 반드시 체인에서 쓰이게 합니다.

- 논스는 DB 카운터에서 빈칸 없이 나눠 주고, 카운터는 Safe의 온체인 논스 아래로 내려가지 않습니다.
- 대기 중인 출금을 취소하면, 같은 논스에 Safe 자기 자신으로 가는 0 ETH 트랜잭션(취소 거래)을 만듭니다. 이미 모은 서명으로 원래 출금이 실행될 수 있으므로, 금액은 취소 거래가 실행될 때까지 묶어 둡니다.
- 실행 직전에 받는 주소를 다시 확인합니다. 그사이 제재 목록에 오르거나 주소록에서 지워졌으면 실행하지 않고 같은 방식으로 취소 거래를 만듭니다.
- 보내기 전에 `estimateGas`로 실행을 흉내 냅니다. 재무 Safe에 아직 스윕되지 않아 돈이 모자라면(`GS013`) 보내지 않고 다음 차례에 다시 봅니다.
- 서비스 밖에서 실행된 경우도 처리합니다. 소유자가 같은 서명으로 직접 실행했으면 `ExecutionSuccess` 로그로 찾아 완료로 기록하고, 다른 트랜잭션이 논스를 썼으면 대기 중인 출금을 새 논스로 다시 올립니다.
- 서명은 서명에서 주소를 복원해 현재 Safe 소유자인지 확인한 뒤 받습니다. 실행할 때는 소유자 주소 순으로 정렬해 붙입니다.

스윕과 Safe 실행은 둘 다 가스 지갑에서 보냅니다. 같은 DB 임대(`gas-wallet`)와 프로세스 안의 직렬화로 둘이 동시에 가스 지갑 논스를 읽지 않게 합니다.

## 원장

복식부기입니다. 분개(journal)마다 자산별로 합이 0이어야 하고, 이는 DB의 지연 제약 트리거가 커밋 때 검사합니다. 기록은 수정·삭제할 수 없고, 바로잡을 때는 반대 분개를 추가합니다.

| 계정 | 뜻 |
| --- | --- |
| `wallet:<주소>` | 그 주소에 있어야 하는 자산 |
| `customer:<계정 ID>` | 고객에게 줄 금액(음수로 쌓임) |
| `withdrawals:pending` | 출금을 위해 묶은 금액 |
| `expense:gas` | 스윕과 Safe 실행에 쓴 가스비 |
| `equity:operator` | 운영자가 가스 지갑에 넣은 ETH |

| 일 | 분개 |
| --- | --- |
| 입금 확정 | `wallet:입금 주소 +x`, `customer:계정 -x` |
| 확정 뒤 블록이 사라짐 | 위 분개의 반대 |
| 가스 충전 | `wallet:가스 지갑 -(x+수수료)`, `wallet:입금 주소 +x`, `expense:gas +수수료` |
| 스윕 | `wallet:입금 주소 -(x+수수료)`, `wallet:재무 Safe +x`, `expense:gas +수수료` |
| 출금 접수 | `customer:계정 +x`, `withdrawals:pending -x` |
| 출금 실행 | `withdrawals:pending +x`, `wallet:재무 Safe -x`, `wallet:가스 지갑 -수수료`, `expense:gas +수수료` |
| 출금 거절·취소 | 접수 분개의 반대 |

`GET /v1/reconciliation`은 원장의 `wallet:*` 계정마다 원장 잔고와 체인 잔고를 비교합니다. 가스비는 영수증의 실제 사용량으로 기록하므로 차이는 0이어야 합니다. 서비스가 모르는 돈(스캔을 시작하기 전에 들어온 입금 등)이 있으면 그만큼 차이로 나타나고, 스윕은 그 돈을 가스비로 쓰지 않습니다.

## 구성

| 경로 | 내용 |
| --- | --- |
| `apps/api` | NestJS 12, Prisma 7(PostgreSQL), viem. API와 스캐너·스윕·Safe 실행 워커 |
| `apps/web` | Next.js 16 콘솔, wagmi. `/api/*`는 API로, `/rpc`는 체인 노드로 넘김 |
| `contracts` | 테스트용 ERC-20(TestUSD) |
| `apps/api/src/contracts` | `make contracts`가 쓰는 ABI·바이트코드. Safe 1.4.1은 `@safe-global/safe-contracts@1.4.1-2` 패키지의 빌드 산출물을 그대로 씀 |
| `apps/api/src/scenarios` | 장애 시나리오 실행기(`make scenarios`) |
| `compose.yaml` | PostgreSQL 17(127.0.0.1:54350), Anvil(127.0.0.1:8547, 2초마다 블록, 최근 256블록 상태만 보관) |

## 로컬에서 실행

필요한 것: Docker, Node 22, pnpm 10

```bash
make up        # PostgreSQL, Anvil
make install
make api       # 마이그레이션 후 http://127.0.0.1:3100
make web       # http://127.0.0.1:3101
make test      # 단위 테스트, e2e 테스트(make up 필요)
make check     # 포맷, 린트, 타입 검사, 빌드
make scenarios # 장애 시나리오, 결과는 docs/scenarios
```

Anvil에서는 개발용 키를 씁니다. 재무 Safe는 Anvil 개발 계정 1~3이 소유한 2-of-3 Safe이고, 주소는 xpub에서 정해지므로 API가 미리 압니다. 콘솔의 재무 Safe 화면에서 "Anvil 개발 계정"으로 연결하면 노드가 이 계정들로 서명합니다.

다른 체인에서는 `DEPOSIT_XPUB`(API), `MASTER_MNEMONIC` 또는 `MASTER_KEYSTORE`와 `KEYSTORE_PASSWORD`(워커), `TREASURY_ADDRESS`(재무 Safe), 콘솔의 `NEXT_PUBLIC_CHAIN_ID`가 필요합니다. API는 처음 시작할 때 DB를 체인 ID와 xpub에 묶고, 다른 값으로는 시작하지 않습니다.

Anvil에서 흐름을 돌려 보는 명령:

```bash
make dev-safe                     # 재무 Safe 배포
make fund-gas ETH=1               # 가스 지갑 충전과 기록
make price SYMBOL=ETH KRW=5000000 # 원화 시세
make dev-token                    # TestUSD 배포·등록, 스윕 최소 1 TUSD
make send-eth TO=0x... ETH=0.5    # 입금 주소로 ETH
make mint TO=0x... AMOUNT=25      # 입금 주소로 TUSD
make sanctions FILE=sdn.csv       # OFAC SDN 주소 가져오기
```

## 장애 시나리오

`make scenarios`는 빌드한 API를 실제 프로세스로 띄우고(워커 켬), 바깥에서 장애를 일으킨 뒤 결과를 `docs/scenarios`에 씁니다. 시나리오마다 새 DB와 새 HD 키, 새 재무 Safe를 씁니다.

| 시나리오 | 일으킨 것 | 확인한 것 |
| --- | --- | --- |
| [reorg](docs/scenarios/reorg.md) | `evm_revert`로 입금 블록 제거, 확정 전과 뒤 한 번씩 | 확정 전이면 제외, 확정 뒤면 반대 분개. 분개는 입금 1건과 반대 분개 1건 |
| [kill](docs/scenarios/kill.md) | API 2개 중 가스 지갑 임대를 가진 쪽을 가스 충전과 `execTransaction` 전송 직후 SIGKILL, mempool 비움 | 다른 인스턴스가 저장된 서명 바이트를 그대로 재전송. 가스 지갑 체인 논스 = 서비스가 보낸 거래 수 |
| [owners-direct](docs/scenarios/owners-direct.md) | 소유자가 서명을 모아 Safe를 직접 실행, 대기 중인 논스를 다른 거래로 씀 | 직접 실행은 로그로 찾아 완료 처리, 빼앗긴 논스의 출금은 새 논스로 다시 올림 |
| [policy-change](docs/scenarios/policy-change.md) | 서명 도중 받는 주소를 제재 목록에 추가 | 실행 직전 검사에서 막고 같은 논스에 취소 거래. 취소 실행 전까지 금액은 묶임, 원래 서명은 Safe가 거부 |
| [shortfall](docs/scenarios/shortfall.md) | 스윕 전에 서명이 끝난 출금 | `GS013` 흉내 실패로 보내지 않고 대기, 스윕 뒤 실행 |
| [concurrent](docs/scenarios/concurrent.md) | 1일 한도 200만 원에 25만 원 출금 20건을 API 2개에 동시에 | 8건만 접수, Safe 논스 0~7, 모두 실행 |

kill 시나리오에서 버그를 하나 찾았습니다. 가스 지갑이 입금 주소로 보낸 충전 ETH를 스캐너가 고객 입금으로 잡아, 같은 돈이 원장에 두 번 들어갔습니다. 그러자 ETH 스윕이 체인 잔고보다 큰 금액으로 서명되어 계속 거부됐습니다. 스캐너는 이제 스윕 테이블에 기록된 충전 거래를 입금에서 뺍니다. e2e 테스트는 충전 뒤 스캐너를 돌리지 않아 놓쳤던 경우라 테스트도 추가했습니다.

## Sepolia

2026-12-08에 Sepolia에서 입금 → 스윕 → 정책 검사 → 소유자 2명 서명 → 실행까지 돌렸습니다. 재무 Safe는 Safe{Wallet}이 만든 1.5.0이고, 출금 실행 뒤 모든 지갑의 대사 차이는 0이었습니다. 이때 Safe 1.5.0으로 가는 ETH 스윕의 가스 추정이 모자라 142번 revert된 버그를 찾아 고쳤습니다. 주소, 거래, 원장 기록은 [docs/sepolia.md](docs/sepolia.md)에 있습니다.

![출금 상세](docs/images/withdrawal.png)

API는 :3110, 콘솔은 :3111에 따로 띄웁니다. 마스터 키는 저장소 밖(`~/.custody-wallet/sepolia-master.json`)에 scrypt와 AES-256-GCM으로 암호화해 둡니다. 니모닉은 화면에 나오지 않고, 비밀번호는 `KEYSTORE_PASSWORD` 환경변수로만 받습니다. 재무 Safe는 Safe{Wallet}(https://app.safe.global)에서 소유자 지갑으로 만듭니다. Safe 1.3.0 이상은 서명 형식이 같아서 그대로 씁니다.

```bash
read -r -s KEYSTORE_PASSWORD && export KEYSTORE_PASSWORD
make sepolia-keys                              # xpub, 가스 지갑 주소 출력
make api-sepolia TREASURY_ADDRESS=0x...        # Safe 주소
make web-sepolia                               # http://127.0.0.1:3111
```

## 설계 결정

| ADR | 내용 |
| --- | --- |
| [0001](docs/adr/0001-deposit-addresses.md) | 입금 주소는 HD 파생 EOA, CREATE2 포워더와 비교 |
| [0002](docs/adr/0002-treasury-safe.md) | 재무 지갑은 Safe 2-of-3, 서비스는 소유자 키를 갖지 않음 |
| [0003](docs/adr/0003-ledger.md) | 고객 잔고는 원장에서, 체인 잔고는 대사로 확인 |
| [0004](docs/adr/0004-safe-nonce.md) | 한 번 준 Safe 논스는 취소 거래로라도 반드시 씀 |

## API

| 메서드 | 경로 | 설명 |
| --- | --- | --- |
| `GET` | `/healthz` | 체인 ID, 최신 블록, DB 연결 |
| `POST` | `/v1/accounts` | `{"externalId"}`. 새 계정 201, 같은 외부 ID면 기존 계정 200 |
| `GET` | `/v1/accounts`, `/v1/accounts/{id}` | 계정과 입금 주소 |
| `GET` | `/v1/accounts/{id}/balances` | 자산별 잔고(묶인 금액 제외) |
| `GET` `POST` | `/v1/accounts/{id}/addresses` | 출금 주소록. `{"address", "label", "beneficiaryName", "walletType", "vaspName"}` |
| `DELETE` | `/v1/accounts/{id}/addresses/{entryId}` | 주소록에서 삭제 |
| `GET` | `/v1/deposits` | 입금 (`accountId`, `status`) |
| `POST` | `/v1/assets` | `{"contract", "sweepMin"}`. 토큰 등록, 심볼과 자릿수는 체인에서 읽음 |
| `GET` | `/v1/assets` | 자산 |
| `PUT` | `/v1/assets/{id}/price` | `{"krw"}`. 1단위 원화 시세 |
| `GET` | `/v1/sweeps` | 스윕 |
| `POST` | `/v1/withdrawals` | `{"accountId", "requestId", "assetId", "to", "amount"}`. 정책 결과와 함께 201(거절 포함), 같은 `requestId`면 200 |
| `GET` | `/v1/withdrawals`, `/v1/withdrawals/{id}` | 출금, 정책 검사 결과, Safe 거래 |
| `POST` | `/v1/withdrawals/{id}/approve`, `/reject` | `{"note"}`. 검토 대기 출금 승인·거절 |
| `POST` | `/v1/withdrawals/{id}/cancel` | `{"note"}`. 실행 전 출금 취소 |
| `GET` `PUT` | `/v1/policy` | 출금 한도와 기준 |
| `GET` `POST` | `/v1/sanctions` | 제재 주소. `{"source", "addresses"}` 또는 `{"source", "sdnCsv"}` |
| `DELETE` | `/v1/sanctions/{address}` | 제재 주소 삭제 |
| `GET` | `/v1/safe` | 재무 Safe 소유자·기준·논스, 대기열 |
| `GET` | `/v1/safe/txs/{id}` | Safe 거래와 서명할 EIP-712 데이터 |
| `POST` | `/v1/safe/txs/{id}/signatures` | `{"signature"}`. 소유자 서명 |
| `GET` | `/v1/wallets` | 재무 Safe, 가스 지갑 |
| `POST` | `/v1/wallets/gas/fundings` | `{"txHash"}`. 가스 지갑으로 보낸 ETH를 체인에서 확인하고 기록 |
| `GET` | `/v1/reconciliation` | 지갑별 원장 잔고와 체인 잔고 |

## 테스트

e2e 테스트는 테스트마다 새 DB와 새 HD 키(그래서 새 재무 Safe)를 쓰고, reorg는 Anvil의 `evm_snapshot`·`evm_revert`로 실제로 일으킵니다.

- 같은 외부 ID로 동시에 10건이 와도 계정은 하나, 동시에 20개 계정을 만들어도 인덱스는 0~19
- 확정 전 블록이 사라진 입금은 제외되고, 같은 거래가 다시 포함되면 한 번만 반영
- 확정 뒤 블록이 사라진 입금은 반대 분개로 취소
- 스캐너 두 개, 스윕 워커 두 개가 동시에 돌아도 중복 없음
- 가스 충전 ETH는 고객 입금으로 잡히지 않음
- 같은 주소의 스윕이 연달아 실패하면 30초부터 두 배씩, 최대 10분 기다린 뒤 다시 시도
- 노드가 잃은 가스 충전과 `execTransaction`은 새로 서명하지 않고 저장한 바이트로 재전송
- 소유자가 아닌 서명, 같은 소유자의 두 번째 서명은 서명 수에 들어가지 않음
- 1일 한도 100만 원에 25만 원 요청 8건을 동시에 보내면 4건만 접수되고 Safe 논스는 0~3
- 취소한 출금의 서명은 취소 거래 실행 뒤 Safe가 거부(논스가 이미 쓰임)
- 서명이 끝난 뒤 제재 목록에 오른 주소로는 실행하지 않음
- ETH와 토큰 출금 뒤 모든 지갑의 원장 잔고와 체인 잔고가 1 wei까지 일치
- 균형이 맞지 않는 분개, 기록된 분개의 수정·삭제는 DB가 거부
