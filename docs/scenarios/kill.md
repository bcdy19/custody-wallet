# kill: 스윕과 출금 실행 도중 프로세스가 죽는다

API 두 개를 띄운다. 가스 지갑 임대를 가진 쪽이 트랜잭션을 서명해 보낸 직후 SIGKILL로 죽이고, 노드의 mempool도 비운다. 남은 인스턴스가 임대 만료(6초) 뒤 이어받아 DB에 저장된 서명 바이트를 그대로 다시 보내야 한다. 새로 서명하면 같은 단계에 트랜잭션이 둘 생기고 가스 지갑 논스가 어긋난다.

- 결과: **통과**
- 실행: `make scenario-kill` (2026-12-07 01:42 UTC, 로컬 Anvil, API 2개, 임대 6초, 재전송 3초)
- 걸린 시간: 48.6s

## 진행

| 시각 | 한 일 |
| --- | --- |
| 11.9s | API 2개 시작, 가스 지갑 1 ETH, TestUSD 등록 |
| 13.2s | 100 TUSD 입금 확정. 입금 주소에 가스가 없어 가스 지갑이 충전 0xfbc3aba1… 전송. 직후 api-1에 SIGKILL, mempool 비움 (노드에서 사라짐 확인) |
| 27.6s | 남은 인스턴스가 이어받아 토큰 스윕 완료 |
| 35.8s | 1 ETH 입금, 재무 Safe로 스윕 |
| 37.0s | 죽은 인스턴스를 다시 시작 |
| 37.7s | 출금 0.15 ETH에 서명 2개. execTransaction 0xcac634c2… 전송 직후 api-2에 SIGKILL, mempool 비움 |
| 48.4s | api-1b에서 이어받아 출금 완료 |

## 확인한 것

- ✅ 가스 충전은 죽기 전에 서명한 그 트랜잭션 그대로 채굴됨
- ✅ execTransaction은 죽기 전에 서명한 그 트랜잭션 그대로 채굴됨
- ✅ 받는 주소에 0.15 ETH
- ✅ 가스 지갑의 체인 논스 2 = 서비스가 보낸 트랜잭션 수 2
- ✅ 모든 지갑의 원장 잔고 = 체인 잔고

## 숫자

| 항목 | 값 |
| --- | --- |
| 출금 상태 | done 1 |
| Safe 거래 | withdrawal executed 1 |
| 스윕 | done 2 |
| 입금 | confirmed 2 |
| 분개 | deposit 2, gas_funding 1, sweep 2, sweep_topup 1, withdrawal 1, withdrawal_hold 1 |
| Safe 논스 | 1 |
| 원장과 체인이 다른 지갑 | 0 |
