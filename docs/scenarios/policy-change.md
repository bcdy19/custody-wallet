# policy-change: 서명 도중 받는 주소가 제재 목록에 오른다

출금이 정책을 통과해 서명을 받는 사이에 받는 주소가 제재 목록에 오른다. 서명이 다 모여도 실행 직전 검사에서 막고, 같은 논스에 취소 거래를 만들어야 한다. 이미 받은 서명으로 원래 출금이 실행될 수 있으므로, 취소 거래가 실행될 때까지 금액은 묶여 있어야 한다.

- 결과: **통과**
- 실행: `make scenario-policy-change` (2026-12-07 01:44 UTC, 로컬 Anvil, API 1개)
- 걸린 시간: 21.8s

## 진행

| 시각 | 한 일 |
| --- | --- |
| 18.2s | 1 ETH 입금, 재무 Safe로 스윕 |
| 18.3s | 출금 0.1 ETH가 정책을 통과, 서명 1개 |
| 18.3s | 받는 주소를 제재 목록에 추가한 뒤 두 번째 서명 |
| 18.7s | 실행 직전 검사에서 막힘: "stopped before execution: address is on the sanctions list". 논스 0에 취소 거래 생성 |
| 21.6s | 취소 거래에 서명 2개, 실행되어 출금 취소 |

## 확인한 것

- ✅ 같은 논스에 취소 거래가 생김
- ✅ 취소 거래 실행 전까지 0.1 ETH는 묶여 있음 (잔고 0.9)
- ✅ 묶였던 금액이 돌아옴 (잔고 1)
- ✅ 받는 주소로는 아무것도 나가지 않음
- ✅ 원래 출금의 서명 2개로 실행하면 Safe가 거부 (논스가 이미 쓰임)
- ✅ 모든 지갑의 원장 잔고 = 체인 잔고

## 숫자

| 항목 | 값 |
| --- | --- |
| 출금 상태 | cancelled 1 |
| Safe 거래 | cancel executed 1, withdrawal replaced 1 |
| 스윕 | done 1 |
| 입금 | confirmed 1 |
| 분개 | deposit 1, gas_funding 1, safe_cancel 1, sweep 1, withdrawal_hold 1, withdrawal_release 1 |
| Safe 논스 | 1 |
| 원장과 체인이 다른 지갑 | 0 |
