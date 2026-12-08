import { parseEther, type Address, type Hex } from 'viem';
import { SafeAbi } from '../contracts/Safe.js';
import { TestUSDAbi, TestUSDBytecode } from '../contracts/TestUSD.js';
import {
  execTransactionData,
  packSignatures,
  safeTxTypedData,
} from '../safe/safe.js';
import {
  anvil,
  client,
  dropAllTransactions,
  owners,
  randomAddress,
  waitFor,
  wallet,
  type Api,
  type World,
} from './harness.js';

export interface Scenario {
  name: string;
  title: string;
  about: string;
  setup: string;
  run: (w: World) => Promise<void>;
}

const ETH_KRW = '5000000';
const eth = (v: string) => parseEther(v);

// Account with a deposit address, an address book entry and a won price for ETH.
async function customer(w: World, api: Api, externalId: string) {
  const acct = await api.send('POST', '/v1/accounts', { externalId });
  const to = randomAddress();
  await api.send('POST', `/v1/accounts/${acct.id}/addresses`, {
    address: to,
    label: 'own wallet',
  });
  return { id: acct.id as number, deposit: acct.depositAddress as Address, to };
}

async function basics(w: World, api: Api): Promise<void> {
  await w.fundGas(api, eth('1'));
  await api.send('PUT', '/v1/assets/1/price', { krw: ETH_KRW });
  await api.send('PUT', '/v1/policy', { cooldownSec: 0 });
}

async function depositEth(
  w: World,
  api: Api,
  c: { id: number; deposit: Address },
  amount: bigint,
) {
  await w.mined(await wallet.sendTransaction({ to: c.deposit, value: amount }));
  await waitFor(
    'the deposit to be credited',
    async () => (await w.balance(api, c.id)) >= amount,
  );
}

async function swept(w: World) {
  await waitFor('sweeps to finish', async () => {
    const [{ open, done }] = await w.sql<{ open: number; done: number }>(
      `SELECT count(*) FILTER (WHERE status IN ('topup_sent','sweep_sent'))::int AS open,
              count(*) FILTER (WHERE status = 'done')::int AS done FROM sweeps`,
    );
    return open === 0 && done > 0;
  });
}

async function withdraw(
  api: Api,
  c: { id: number; to: Address },
  amount: bigint,
  requestId: string,
) {
  return api.send('POST', '/v1/withdrawals', {
    accountId: c.id,
    requestId,
    assetId: 1,
    to: c.to,
    amount: amount.toString(),
  });
}

const withdrawal = (api: Api, id: number) => api.get(`/v1/withdrawals/${id}`);

async function until(api: Api, id: number, status: string) {
  return waitFor(`withdrawal ${id} to be ${status}`, async () => {
    const x = await withdrawal(api, id);
    return x.status === status ? x : undefined;
  });
}

const sigsOf = (w: World, safeTxId: number) =>
  w.sql<{ signer: string; signature: string }>(
    `SELECT signer, signature FROM safe_signatures WHERE safe_tx_id = ${safeTxId}`,
  );

async function withMiningPaused<T>(fn: () => Promise<T>): Promise<T> {
  await anvil.setIntervalMining({ interval: 0 });
  try {
    return await fn();
  } finally {
    await anvil.setIntervalMining({ interval: 2 });
  }
}

export const scenarios: Scenario[] = [
  {
    name: 'reorg',
    title: '입금이 든 블록이 체인에서 사라진다',
    about:
      '블록 생성을 멈추고 Anvil의 `evm_snapshot`·`evm_revert`로 입금이 든 블록을 없앤 뒤 다른 블록을 쌓는다. 확정 전이면 입금에서 빼고, 확정 뒤면 반대 분개로 고객 잔고를 되돌려야 한다. 스윕이 끼어들지 않도록 ETH 스윕 최소 금액을 크게 잡았다.',
    setup: 'API 1개, 확정 깊이 2블록',
    async run(w) {
      const r = w.report;
      const api = await w.start('api-1');
      await w.sql(`UPDATE assets SET sweep_min = 1e30 WHERE contract IS NULL`);
      const c = await customer(w, api, 'reorg');
      const status = async () =>
        (await api.get(`/v1/deposits?accountId=${c.id}`)).deposits.map(
          (d: { status: string }) => d.status,
        );

      await withMiningPaused(async () => {
        r.step('블록 생성을 멈춤');
        const before = await anvil.snapshot();
        await wallet.sendTransaction({ to: c.deposit, value: eth('0.3') });
        await anvil.mine({ blocks: 1 });
        await waitFor('a pending deposit', async () =>
          (await status()).includes('pending'),
        );
        r.step('0.3 ETH 입금이 든 블록 1개를 만듦. 입금은 확인 중(pending)');
        await anvil.revert({ id: before });
        await anvil.mine({ blocks: 2 });
        await waitFor('the deposit to be reorged', async () =>
          (await status()).includes('reorged'),
        );
        r.step(
          '그 블록 전으로 되돌리고 다른 블록 2개를 쌓음. 입금은 제외(reorged)',
        );
        r.check(
          (await w.balance(api, c.id)) === 0n,
          '확정 전에 사라진 입금은 잔고에 들어가지 않음 (잔고 0)',
        );

        const credited = await anvil.snapshot();
        await wallet.sendTransaction({ to: c.deposit, value: eth('0.4') });
        await anvil.mine({ blocks: 3 });
        await waitFor(
          'the deposit to be credited',
          async () => (await w.balance(api, c.id)) === eth('0.4'),
        );
        r.step('0.4 ETH 입금 뒤 블록 3개. 확정되어 잔고 0.4 ETH');
        await anvil.revert({ id: credited });
        await anvil.mine({ blocks: 4 });
        await waitFor('the credit to be reversed', async () =>
          (await status()).includes('reversed'),
        );
        r.step(
          '입금 전으로 되돌리고 다른 블록 4개를 쌓음. 입금은 확정 후 취소(reversed)',
        );
      });
      r.step('블록 생성 재개');

      r.check(
        (await w.balance(api, c.id)) === 0n,
        '확정 뒤 사라진 입금은 반대 분개로 되돌아감 (잔고 0)',
      );
      const kinds = (
        await w.sql<{ kind: string }>(
          `SELECT kind FROM journals WHERE kind LIKE 'deposit%' ORDER BY id`,
        )
      ).map((j) => j.kind);
      r.check(
        kinds.join() === 'deposit,deposit_reversal',
        `분개는 입금 1건과 그 반대 분개 1건뿐 (${kinds.join(', ')})`,
      );
      const off = await w.mismatches(api);
      r.check(off.length === 0, '모든 지갑의 원장 잔고 = 체인 잔고');
      await w.summarize(api);
    },
  },

  {
    name: 'kill',
    title: '스윕과 출금 실행 도중 프로세스가 죽는다',
    about:
      'API 두 개를 띄운다. 가스 지갑 임대를 가진 쪽이 트랜잭션을 서명해 보낸 직후 SIGKILL로 죽이고, 노드의 mempool도 비운다. 남은 인스턴스가 임대 만료(6초) 뒤 이어받아 DB에 저장된 서명 바이트를 그대로 다시 보내야 한다. 새로 서명하면 같은 단계에 트랜잭션이 둘 생기고 가스 지갑 논스가 어긋난다.',
    setup: 'API 2개, 임대 6초, 재전송 3초',
    async run(w) {
      const r = w.report;
      const a = await w.start('api-1');
      await w.start('api-2');
      await basics(w, a);
      const token = (
        await client.waitForTransactionReceipt({
          hash: await wallet.deployContract({
            abi: TestUSDAbi,
            bytecode: TestUSDBytecode,
          }),
        })
      ).contractAddress!;
      await a.send('POST', '/v1/assets', {
        contract: token,
        sweepMin: '1000000',
      });
      const c = await customer(w, a, 'kill');
      r.step('API 2개 시작, 가스 지갑 1 ETH, TestUSD 등록');

      const topup = await withMiningPaused(async () => {
        await wallet.writeContract({
          address: token,
          abi: TestUSDAbi,
          functionName: 'mint',
          args: [c.deposit, 100_000_000n],
        });
        await anvil.mine({ blocks: 3 });
        const row = await waitFor('a top-up to be sent', async () => {
          const [s] = await w.sql<{ topup_tx: string }>(
            `SELECT topup_tx FROM sweeps WHERE status = 'topup_sent'`,
          );
          return s;
        });
        const holder = (await w.leaseHolder())!;
        await holder.kill();
        await dropAllTransactions();
        const lost = await client
          .getTransaction({ hash: row.topup_tx as Hex })
          .then(() => false)
          .catch(() => true);
        r.step(
          `100 TUSD 입금 확정. 입금 주소에 가스가 없어 가스 지갑이 충전 ${row.topup_tx.slice(0, 10)}… 전송. 직후 ${holder.label}에 SIGKILL, mempool 비움${lost ? ' (노드에서 사라짐 확인)' : ''}`,
        );
        return row.topup_tx;
      });
      await swept(w);
      const sweeps = await w.sql<{ topup_tx: string | null; status: string }>(
        `SELECT topup_tx, status FROM sweeps ORDER BY id`,
      );
      r.step(`남은 인스턴스가 이어받아 토큰 스윕 완료`);
      r.check(
        sweeps[0].topup_tx === topup && sweeps[0].status === 'done',
        '가스 충전은 죽기 전에 서명한 그 트랜잭션 그대로 채굴됨',
      );
      const live = w.apis.find((x) => x.alive)!;
      await depositEth(w, live, c, eth('1'));
      await waitFor('the ETH sweep', async () => {
        const [{ n }] = await w.sql<{ n: number }>(
          `SELECT count(*)::int AS n FROM sweeps WHERE status = 'done'`,
        );
        return n === 2;
      });
      r.step('1 ETH 입금, 재무 Safe로 스윕');

      const alive = w.apis.find((x) => x.alive)!;
      const restarted = await w.start('api-1b');
      r.step('죽은 인스턴스를 다시 시작');
      const wd = await withdraw(alive, c, eth('0.15'), 'kill-1');
      await w.signWith(alive, wd.safeTx.id, [owners[0]]);
      const exec = await withMiningPaused(async () => {
        await w.signWith(restarted, wd.safeTx.id, [owners[1]]);
        const t = await waitFor('execTransaction to be sent', async () => {
          const x = await withdrawal(alive, wd.id);
          return x.safeTx.execTx as string | null;
        });
        const holder = (await w.leaseHolder())!;
        await holder.kill();
        await dropAllTransactions();
        r.step(
          `출금 0.15 ETH에 서명 2개. execTransaction ${t.slice(0, 10)}… 전송 직후 ${holder.label}에 SIGKILL, mempool 비움`,
        );
        return t;
      });
      const survivor = w.apis.find((x) => x.alive)!;
      const done = await until(survivor, wd.id, 'done');
      r.step(`${survivor.label}에서 이어받아 출금 완료`);
      r.check(
        done.safeTx.execTx === exec,
        'execTransaction은 죽기 전에 서명한 그 트랜잭션 그대로 채굴됨',
      );
      r.check(
        (await client.getBalance({ address: c.to })) === eth('0.15'),
        '받는 주소에 0.15 ETH',
      );

      const [{ n }] = await w.sql<{ n: number }>(
        `SELECT (SELECT count(*) FROM sweeps WHERE topup_tx IS NOT NULL) + (SELECT count(*) FROM safe_txs WHERE exec_tx IS NOT NULL) AS n`,
      );
      const nonce = await client.getTransactionCount({ address: w.gas });
      r.check(
        nonce === Number(n),
        `가스 지갑의 체인 논스 ${nonce} = 서비스가 보낸 트랜잭션 수 ${n}`,
      );
      r.check(
        (await w.mismatches(survivor)).length === 0,
        '모든 지갑의 원장 잔고 = 체인 잔고',
      );
      await w.summarize(survivor);
    },
  },

  {
    name: 'owners-direct',
    title: '소유자가 서비스를 거치지 않고 Safe를 쓴다',
    about:
      'Safe 실행은 누구나 할 수 있다. 소유자가 서명을 모아 직접 실행하면, 서비스는 `ExecutionSuccess` 로그로 찾아 완료로 기록해야 한다. 소유자가 다른 트랜잭션으로 대기 중인 논스를 써 버리면, 그 논스의 서명은 쓸모가 없으므로 출금을 새 논스로 다시 올려야 한다.',
    setup: 'API 1개',
    async run(w) {
      const r = w.report;
      const api = await w.start('api-1');
      await basics(w, api);
      const c = await customer(w, api, 'direct');
      await depositEth(w, api, c, eth('1'));
      await swept(w);
      r.step('1 ETH 입금, 재무 Safe로 스윕');

      const w1 = await withdraw(api, c, eth('0.1'), 'direct-1');
      const sigs = [];
      for (const o of owners.slice(0, 2))
        sigs.push({
          signer: o.address,
          signature: await w.signature(api, w1.safeTx.id, o),
        });
      await w.signWith(api, w1.safeTx.id, [owners[0]]);
      const call = {
        to: c.to,
        value: eth('0.1'),
        data: '0x' as Hex,
        nonce: 0n,
      };
      await w.mined(
        await wallet.sendTransaction({
          to: w.safe,
          data: execTransactionData(call, packSignatures(sigs)),
        }),
      );
      r.step(
        '출금 1(논스 0): 서비스에는 서명 1개만 내고, 소유자가 서명 2개로 직접 실행',
      );
      const d1 = await until(api, w1.id, 'done');
      r.step('서비스가 ExecutionSuccess 로그를 찾아 출금 1을 완료로 기록');
      r.check(
        d1.safeTx.execTx === null,
        '서비스는 아무것도 보내지 않았고 가스비도 기록하지 않음',
      );

      const w2 = await withdraw(api, c, eth('0.1'), 'direct-2');
      await w.signWith(api, w2.safeTx.id, [owners[0]]);
      const other = {
        to: w.safe,
        value: 0n,
        data: '0x' as Hex,
        nonce: BigInt(w2.safeTx.nonce),
      };
      const typed = safeTxTypedData(31337, w.safe, other);
      const otherSigs = await Promise.all(
        owners.slice(1, 3).map(async (o) => ({
          signer: o.address,
          signature: await o.signTypedData(typed),
        })),
      );
      await w.mined(
        await wallet.sendTransaction({
          to: w.safe,
          data: execTransactionData(other, packSignatures(otherSigs)),
        }),
      );
      r.step(
        `출금 2(논스 ${w2.safeTx.nonce}) 서명 1개 뒤, 소유자들이 같은 논스에 다른 트랜잭션을 직접 실행`,
      );
      const moved = await waitFor(
        'withdrawal 2 to move to a new nonce',
        async () => {
          const x = await withdrawal(api, w2.id);
          return x.safeTx.nonce !== w2.safeTx.nonce ? x : undefined;
        },
      );
      r.step(
        `출금 2를 논스 ${moved.safeTx.nonce}로 다시 올림. 이전 서명은 버려짐`,
      );
      r.check(
        moved.status === 'queued' && moved.safeTx.signatures.length === 0,
        '새 Safe 거래는 서명 0개에서 다시 시작',
      );
      await w.signWith(api, moved.safeTx.id, owners.slice(0, 2));
      await until(api, w2.id, 'done');
      r.step('서명 2개 뒤 출금 2 완료');

      r.check(
        (await client.getBalance({ address: c.to })) === eth('0.2'),
        '받는 주소에 0.2 ETH (두 출금 모두 한 번씩)',
      );
      const nonce = await client.readContract({
        address: w.safe,
        abi: SafeAbi,
        functionName: 'nonce',
      });
      r.check(nonce === 3n, `Safe 논스 3 (출금 1, 소유자의 거래, 출금 2)`);
      r.check(
        (await w.mismatches(api)).length === 0,
        '모든 지갑의 원장 잔고 = 체인 잔고',
      );
      await w.summarize(api);
    },
  },

  {
    name: 'policy-change',
    title: '서명 도중 받는 주소가 제재 목록에 오른다',
    about:
      '출금이 정책을 통과해 서명을 받는 사이에 받는 주소가 제재 목록에 오른다. 서명이 다 모여도 실행 직전 검사에서 막고, 같은 논스에 취소 거래를 만들어야 한다. 이미 받은 서명으로 원래 출금이 실행될 수 있으므로, 취소 거래가 실행될 때까지 금액은 묶여 있어야 한다.',
    setup: 'API 1개',
    async run(w) {
      const r = w.report;
      const api = await w.start('api-1');
      await basics(w, api);
      const c = await customer(w, api, 'sanction');
      await depositEth(w, api, c, eth('1'));
      await swept(w);
      r.step('1 ETH 입금, 재무 Safe로 스윕');

      const wd = await withdraw(api, c, eth('0.1'), 'sanction-1');
      await w.signWith(api, wd.safeTx.id, [owners[0]]);
      r.step('출금 0.1 ETH가 정책을 통과, 서명 1개');
      await api.send('POST', '/v1/sanctions', {
        source: 'scenario',
        addresses: [c.to],
      });
      await w.signWith(api, wd.safeTx.id, [owners[1]]);
      r.step('받는 주소를 제재 목록에 추가한 뒤 두 번째 서명');
      const stopped = await until(api, wd.id, 'cancelling');
      r.step(
        `실행 직전 검사에서 막힘: "${stopped.reason}". 논스 ${stopped.safeTx.nonce}에 취소 거래 생성`,
      );
      r.check(stopped.safeTx.kind === 'cancel', '같은 논스에 취소 거래가 생김');
      r.check(
        (await w.balance(api, c.id)) === eth('0.9'),
        '취소 거래 실행 전까지 0.1 ETH는 묶여 있음 (잔고 0.9)',
      );

      await w.signWith(api, stopped.safeTx.id, owners.slice(1, 3));
      await until(api, wd.id, 'cancelled');
      r.step('취소 거래에 서명 2개, 실행되어 출금 취소');
      r.check(
        (await w.balance(api, c.id)) === eth('1'),
        '묶였던 금액이 돌아옴 (잔고 1)',
      );
      r.check(
        (await client.getBalance({ address: c.to })) === 0n,
        '받는 주소로는 아무것도 나가지 않음',
      );

      const sigs = await sigsOf(w, wd.safeTx.id);
      const call = {
        to: c.to,
        value: eth('0.1'),
        data: '0x' as Hex,
        nonce: BigInt(wd.safeTx.nonce),
      };
      const replay = await client
        .call({
          account: wallet.account,
          to: w.safe,
          data: execTransactionData(call, packSignatures(sigs)),
        })
        .then(() => 'executed')
        .catch(() => 'reverted');
      r.check(
        replay === 'reverted',
        '원래 출금의 서명 2개로 실행하면 Safe가 거부 (논스가 이미 쓰임)',
      );
      r.check(
        (await w.mismatches(api)).length === 0,
        '모든 지갑의 원장 잔고 = 체인 잔고',
      );
      await w.summarize(api);
    },
  },

  {
    name: 'shortfall',
    title: '재무 Safe에 출금할 돈이 아직 없다',
    about:
      '고객 잔고는 입금 확정 때 생기지만, 돈이 재무 Safe에 오는 것은 스윕 뒤다. 그 사이 서명이 끝난 출금은 실행하면 Safe 안에서 실패한다(`GS013`). 서비스는 `estimateGas`로 미리 흉내 내고, 실패하면 보내지 않고 기다려야 한다. 스윕 최소 금액을 크게 잡아 스윕을 막았다가 푼다.',
    setup: 'API 1개',
    async run(w) {
      const r = w.report;
      const api = await w.start('api-1');
      await basics(w, api);
      await w.sql(`UPDATE assets SET sweep_min = 1e30 WHERE contract IS NULL`);
      const c = await customer(w, api, 'short');
      await depositEth(w, api, c, eth('1'));
      r.step('1 ETH 입금 확정, 스윕은 막아 둠');
      const wd = await withdraw(api, c, eth('0.1'), 'short-1');
      await w.signWith(api, wd.safeTx.id, owners.slice(0, 2));
      const waiting = await waitFor('the simulation to fail', async () => {
        const x = await withdrawal(api, wd.id);
        return x.safeTx.error ? x : undefined;
      });
      r.step(
        `출금 0.1 ETH 서명 2개. 실행 전 흉내에서 실패: "${waiting.safeTx.error}"`,
      );
      r.check(
        waiting.safeTx.execTx === null,
        '실패할 트랜잭션은 보내지 않음 (가스비 0)',
      );
      r.check(
        (await client.getTransactionCount({ address: w.gas })) === 0,
        '가스 지갑 논스 0',
      );

      await w.sql(
        `UPDATE assets SET sweep_min = 10000000000000000 WHERE contract IS NULL`,
      );
      r.step('스윕을 풂');
      await swept(w);
      r.step('입금 주소에서 재무 Safe로 스윕');
      const done = await until(api, wd.id, 'done');
      r.step('다음 차례에 출금 실행');
      r.check(done.safeTx.error === null, '실행 뒤 오류 기록이 지워짐');
      r.check(
        (await client.getBalance({ address: c.to })) === eth('0.1'),
        '받는 주소에 0.1 ETH',
      );
      r.check(
        (await w.mismatches(api)).length === 0,
        '모든 지갑의 원장 잔고 = 체인 잔고',
      );
      await w.summarize(api);
    },
  },

  {
    name: 'concurrent',
    title: '두 인스턴스에 출금 요청이 한꺼번에 몰린다',
    about:
      '1일 한도 200만 원에 25만 원짜리 출금 20건을 API 두 개에 동시에 보낸다. 계정 행 잠금으로 정확히 8건만 받아야 하고, Safe 논스는 0~7로 빈칸·중복 없이 나가야 한다. 받은 8건에 모두 서명해 실행까지 확인한다.',
    setup: 'API 2개, 요청 20건',
    async run(w) {
      const r = w.report;
      const a = await w.start('api-1');
      const b = await w.start('api-2');
      await basics(w, a);
      await a.send('PUT', '/v1/policy', {
        dailyLimitKrw: '2000000',
        structuringCount: 100,
      });
      const c = await customer(w, a, 'burst');
      await depositEth(w, a, c, eth('2'));
      await swept(w);
      r.step('2 ETH 입금, 스윕. 1일 한도 200만 원');

      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          withdraw(i % 2 ? b : a, c, eth('0.05'), `burst-${i}`),
        ),
      );
      const queued = results.filter((x) => x.status === 'queued');
      const rejected = results.filter((x) => x.status === 'rejected');
      r.step(`20건 동시 요청: 접수 ${queued.length}, 거절 ${rejected.length}`);
      r.check(queued.length === 8, '정확히 8건 접수 (8 × 25만 원 = 200만 원)');
      r.check(
        rejected.every(
          (x) =>
            x.checks
              .filter((k: { outcome: string }) => k.outcome === 'fail')
              .map((k: { rule: string }) => k.rule)
              .join() === 'daily_limit',
        ),
        '나머지 12건은 모두 1일 한도로 거절',
      );
      const nonces = queued
        .map((x) => x.safeTx.nonce as number)
        .sort((x, y) => x - y);
      r.check(
        nonces.join() === '0,1,2,3,4,5,6,7',
        `Safe 논스 ${nonces.join(', ')}`,
      );

      for (const [i, x] of queued.entries())
        await w.signWith(i % 2 ? b : a, x.safeTx.id, owners.slice(0, 2));
      r.step('8건에 서명 2개씩');
      await waitFor(
        'every withdrawal to finish',
        async () => {
          const [{ n }] = await w.sql<{ n: number }>(
            `SELECT count(*)::int AS n FROM withdrawals WHERE status = 'done'`,
          );
          return n === 8;
        },
        180_000,
      );
      r.step('8건 모두 실행');
      r.check(
        (await client.getBalance({ address: c.to })) === eth('0.4'),
        '받는 주소에 0.4 ETH',
      );
      r.check((await w.balance(a, c.id)) === eth('1.6'), '고객 잔고 1.6 ETH');
      r.check(
        (await w.mismatches(a)).length === 0,
        '모든 지갑의 원장 잔고 = 체인 잔고',
      );
      await w.summarize(a);
    },
  },
];
