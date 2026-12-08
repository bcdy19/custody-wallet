# Sepolia 데모

2026-12-08, Sepolia(체인 ID 11155111). 시각은 UTC입니다.

![개요](images/overview.png)

## 주소

| 역할 | 주소 | 비고 |
| --- | --- | --- |
| 재무 Safe | [`0x60D560D05ba656f4677Cbc57432c537ffd93EEd6`](https://sepolia.etherscan.io/address/0x60D560D05ba656f4677Cbc57432c537ffd93EEd6) | Safe 1.5.0, 2-of-3, Safe{Wallet}에서 생성 |
| 소유자 1 | [`0x19548fa6BE280461AF9aAe5841ab7594E4F91395`](https://sepolia.etherscan.io/address/0x19548fa6BE280461AF9aAe5841ab7594E4F91395) | MetaMask |
| 소유자 2 | [`0xA9467a76c7461de36E4fe1A4f26872A8634530B6`](https://sepolia.etherscan.io/address/0xA9467a76c7461de36E4fe1A4f26872A8634530B6) | MetaMask |
| 소유자 3 | [`0x530105B358D364185e4eD4E7573E04eA535b0961`](https://sepolia.etherscan.io/address/0x530105B358D364185e4eD4E7573E04eA535b0961) | MetaMask, 서명 안 함 |
| 가스 지갑 | [`0xa950bF8ed2F31E7E7bB702708eACCCb5c0024ABE`](https://sepolia.etherscan.io/address/0xa950bF8ed2F31E7E7bB702708eACCCb5c0024ABE) | 마스터 키 `m/44'/60'/1'/0/0` |
| 입금 주소 | [`0x10f282685e4EB833d718E31bb56b38b82a164bB9`](https://sepolia.etherscan.io/address/0x10f282685e4EB833d718E31bb56b38b82a164bB9) | 계정 `user-1`, HD 인덱스 0 |

서비스는 Safe 1.4.1 기준으로 만들었습니다. 같은 거래를 이 Safe의 `getTransactionHash`로 계산한 값과 서비스가 계산한 EIP-712 해시가 같았고, `ExecutionSuccess` 이벤트도 1.4.1과 같습니다.

## 거래

| 순서 | 거래 | 내용 |
| --- | --- | --- |
| 가스 충전 | [`0x23a1fe49…e163`](https://sepolia.etherscan.io/tx/0x23a1fe4901639734cb6f17b9998a7d93f39e9aad09bb10668312da548948e163) | 소유자 1 → 가스 지갑 0.05 ETH. 콘솔에서 해시로 기록 |
| 입금 | [`0x7b6b81e6…f551`](https://sepolia.etherscan.io/tx/0x7b6b81e65f2bfab0c84aa1a44122585f46a661a1396daaed7bc1d6d92172f551) | 소유자 1 → 입금 주소 0.02 ETH, 블록 12292339. 3블록 뒤 확정 |
| 스윕 실패 | [`0xb6a5a1c2…b549`](https://sepolia.etherscan.io/tx/0xb6a5a1c281d8445d822cf606c87d53804d8e62301ef70fe842324184e7ecb549) 외 141건 | 가스 부족으로 revert. 01:33~03:51 |
| 스윕 | [`0xec664d9e…fe51`](https://sepolia.etherscan.io/tx/0xec664d9ef0bdc47f975c142978a16a7ec75ed19858bd57487f7841ef2798fe51) | 입금 주소 → 재무 Safe 0.019997527343976482 ETH. 수정 후 04:01 |
| 출금 실행 | [`0x3bb96788…de5a`](https://sepolia.etherscan.io/tx/0x3bb967887fe80d93370da2f884d023cf59376bdedd97ca71a63b4a4ec6e7de5a) | 가스 지갑이 `execTransaction` 전송. 재무 Safe → 소유자 1 0.005 ETH, Safe 논스 0, 175,709 gas |

## 출금

정책은 등록 후 대기만 86,400초에서 60초로 바꿨습니다(정책 v2). ETH 시세는 5,000,000원으로 넣었습니다.

| ID | 금액 | 결과 | 걸린 규칙 |
| --- | --- | --- | --- |
| 1 | 0.005 ETH | 거절 | 등록 후 대기: 주소록 등록 18초 뒤 요청 |
| 2 | 0.05 ETH | 거절 | 잔고: 0.02 ETH 보유 |
| 3 | 0.005 ETH | 완료 | - |

출금 3의 Safe 거래:

| 시각 | 일 |
| --- | --- |
| 04:45:23 | 요청, 정책 통과, 금액 묶음, Safe 논스 0 배정 |
| 04:45:38 | 소유자 1 서명 |
| 04:45:46 | 소유자 2 서명, 서명 기준 도달 |
| 04:46:25 | 실행 확인. `ExecutionSuccess`의 해시 `0x3947a614…aa72` = 서비스가 만든 SafeTx 해시 |

![출금 상세](images/withdrawal.png)

![재무 Safe](images/safe.png)

## 원장과 체인 잔고

출금 실행 뒤:

| 지갑 | 원장 | 체인 | 차이 |
| --- | --- | --- | --- |
| 재무 Safe | 0.014997527343976482 | 0.014997527343976482 | 0 |
| 가스 지갑 | 0.049999956647142721 | 0.049999956647142721 | 0 |
| 입금 주소 | 0.000000009941329792 | 0.000000009941329792 | 0 |

`expense:gas`에 기록된 가스비:

| 분개 | 건수 | ETH |
| --- | --- | --- |
| 스윕 실패 | 142 | 0.000002453876726126 |
| 스윕 | 1 | 0.0000000088379676 |
| 출금 실행 | 1 | 0.000000043352857279 |

![원장과 체인 잔고](images/reconciliation.png)

## 스윕 가스 부족

입금 주소에서 재무 Safe로 ETH를 보낼 때 가스 한도를 `estimateGas`로 정하는데, 금액 0으로 추정하고 있었습니다.

| Safe | 금액 0 추정 | 금액 1 wei 추정 |
| --- | --- | --- |
| 1.4.1 (Anvil) | 27,329 | 27,329 |
| 1.5.0 (Sepolia) | 21,886 | 28,066 |

1.5.0은 금액이 0이면 더 싼 경로로 끝나서, 추정한 21,886으로 보낸 실제 송금이 모두 revert됐습니다. 스윕 워커는 실패를 기록하고 다음 주기에 같은 스윕을 다시 계획해서 2시간 18분 동안 142번 보냈습니다. Anvil의 e2e 테스트와 장애 시나리오는 1.4.1만 써서 드러나지 않았습니다.

- 가스는 1 wei 송금으로 추정합니다.
- 같은 주소의 스윕이 n번 연속 실패하면 30초 × 2^(n-1), 최대 10분을 기다린 뒤 다시 계획합니다. e2e 테스트가 이 대기를 확인하고, 대기 조건을 빼면 테스트가 실패합니다.
- 실패한 거래의 가스비는 영수증대로 원장에 들어가서 대사 차이는 생기지 않았습니다.
