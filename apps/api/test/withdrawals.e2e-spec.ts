import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  parseEther,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import {
  generatePrivateKey,
  mnemonicToAccount,
  privateKeyToAccount,
} from 'viem/accounts';
import { SafeAbi } from '../src/contracts/Safe.js';
import { ScannerService } from '../src/deposits/scanner.service.js';
import { ExecutorService } from '../src/safe/executor.service.js';
import { ensureSafe } from '../src/safe/deploy.js';
import {
  DEV_MNEMONIC,
  DEV_OWNERS,
  DEV_THRESHOLD,
  devSaltNonce,
  execTransactionData,
  packSignatures,
  safeTxTypedData,
} from '../src/safe/safe.js';
import { SweeperService } from '../src/sweeps/sweeper.service.js';
import { boot, freshKeys, sql } from './app.js';
import {
  deployToken,
  mine,
  mint,
  pauseIntervalMining,
  publicClient,
  sendEth,
  testClient,
  tokenBalance,
  wallet,
} from './chain.js';
import { createTestDb } from './testdb.js';

const owners = [1, 2, 3].map((i) =>
  mnemonicToAccount(DEV_MNEMONIC, { addressIndex: i }),
);
const ETH_KRW = 5_000_000n; // won per ETH
const eth = (v: string) => parseEther(v).toString();

interface SafeTxBody {
  id: number;
  nonce: number;
  kind: string;
  status: string;
  safeTxHash: string;
  execTx: string | null;
  error: string | null;
  signatures: { signer: string }[];
}
interface WithdrawalBody {
  id: number;
  status: string;
  reason: string | null;
  checks: { rule: string; outcome: string }[];
  travelRule: Record<string, unknown> | null;
  safeTx: SafeTxBody | null;
}

describe('withdrawals', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: INestApplication;
  let scanner: ScannerService;
  let sweeper: SweeperService;
  let executor: ExecutorService;
  let safe: Address;
  let ethId: number;

  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    const keys = freshKeys();
    db = await createTestDb();
    app = await boot(db.url, {
      WORKERS: 'false',
      CONFIRMATIONS: '2',
      RESEND_AFTER_MS: '500',
      DEPOSIT_XPUB: keys.xpub,
      MASTER_MNEMONIC: keys.mnemonic,
    });
    scanner = app.get(ScannerService);
    sweeper = app.get(SweeperService);
    executor = app.get(ExecutorService);

    const wallets = (await http().get('/v1/wallets').expect(200)).body;
    safe = await ensureSafe(
      wallet,
      publicClient,
      DEV_OWNERS,
      DEV_THRESHOLD,
      devSaltNonce(keys.xpub),
    );
    expect(safe).toBe(wallets.treasury);

    const funding = await sendEth(wallets.gas, parseEther('1'));
    await mine(2);
    await http()
      .post('/v1/wallets/gas/fundings')
      .send({ txHash: funding })
      .expect(201);
    ethId = (await http().get('/v1/assets').expect(200)).body.assets[0].id;
    await http()
      .put(`/v1/assets/${ethId}/price`)
      .send({ krw: ETH_KRW.toString() })
      .expect(200);
    await http().put('/v1/policy').send({ cooldownSec: 0 }).expect(200);
    await scanner.tick();
  });
  afterEach(async () => {
    await app?.close();
    await db.drop();
  });

  // An account credited with `amount` ETH, swept to the treasury Safe unless sweep is false.
  async function funded(externalId: string, amount: string, sweep = true) {
    const acct = (
      await http().post('/v1/accounts').send({ externalId }).expect(201)
    ).body as { id: number; depositAddress: Address };
    await sendEth(acct.depositAddress, parseEther(amount));
    await mine(2);
    await scanner.tick();
    await scanner.tick();
    if (sweep) {
      for (let i = 0; i < 4; i++) {
        await sweeper.tick();
        await mine(2);
      }
      await sweeper.tick();
    }
    return acct;
  }

  async function addAddress(
    accountId: number,
    extra: Record<string, string> = {},
  ): Promise<Address> {
    const to = privateKeyToAccount(generatePrivateKey()).address;
    await http()
      .post(`/v1/accounts/${accountId}/addresses`)
      .send({ address: to, label: 'mine', ...extra })
      .expect(201);
    return to;
  }

  let seq = 0;
  async function withdraw(
    accountId: number,
    to: string,
    amount: string,
    requestId = `req-${++seq}`,
  ): Promise<WithdrawalBody> {
    const res = await http()
      .post('/v1/withdrawals')
      .send({ accountId, requestId, assetId: ethId, to, amount });
    expect(res.status).toBe(201);
    return res.body as WithdrawalBody;
  }

  const failed = (w: WithdrawalBody) =>
    w.checks.filter((c) => c.outcome === 'fail').map((c) => c.rule);

  async function available(accountId: number): Promise<bigint> {
    const { body } = await http()
      .get(`/v1/accounts/${accountId}/balances`)
      .expect(200);
    return BigInt(
      (body.balances as { asset: string; amount: string }[]).find(
        (b) => b.asset === 'ETH',
      )!.amount,
    );
  }

  // Signs a Safe transaction with the given owners through the API's typed data.
  async function sign(safeTxId: number, signers = owners.slice(0, 2)) {
    const { body } = await http().get(`/v1/safe/txs/${safeTxId}`).expect(200);
    const m = body.typedData.message;
    const typed = {
      ...body.typedData,
      message: {
        ...m,
        value: BigInt(m.value),
        safeTxGas: BigInt(m.safeTxGas),
        baseGas: BigInt(m.baseGas),
        gasPrice: BigInt(m.gasPrice),
        nonce: BigInt(m.nonce),
      },
    };
    let last: SafeTxBody | undefined;
    for (const owner of signers) {
      const signature = await owner.signTypedData(typed);
      last = (
        await http()
          .post(`/v1/safe/txs/${safeTxId}/signatures`)
          .send({ signature })
          .expect(201)
      ).body;
    }
    return last!;
  }

  // Runs the executor, mining between rounds, until no Safe transaction is in flight.
  async function execute(rounds = 6): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      await executor.tick();
      const [{ n }] = await sql<{ n: number }>(
        db.url,
        `SELECT count(*)::int AS n FROM safe_txs WHERE status = 'sent'`,
      );
      if (i > 0 && n === 0) return;
      await mine(2);
    }
  }

  const get = async (id: number) =>
    (await http().get(`/v1/withdrawals/${id}`).expect(200))
      .body as WithdrawalBody;

  async function expectReconciled(): Promise<void> {
    const { body } = await http().get('/v1/reconciliation').expect(200);
    const off = (body.wallets as { diff: string }[]).filter(
      (w) => w.diff !== '0',
    );
    expect(off).toEqual([]);
  }

  it('pays a withdrawal from the Safe after two owners sign', async () => {
    const alice = await funded('alice', '1');
    const to = await addAddress(alice.id);
    const before = await available(alice.id);

    const w = await withdraw(alice.id, to, eth('0.1'));
    expect(w.status).toBe('queued');
    expect(failed(w)).toEqual([]);
    expect(w.safeTx).toMatchObject({ nonce: 0, status: 'signing' });
    expect(await available(alice.id)).toBe(before - parseEther('0.1'));

    // The hash the owners sign is the one the Safe computes.
    const onchain = await publicClient.readContract({
      address: safe,
      abi: SafeAbi,
      functionName: 'getTransactionHash',
      args: [
        to,
        parseEther('0.1'),
        '0x',
        0,
        0n,
        0n,
        0n,
        zeroAddress,
        zeroAddress,
        0n,
      ],
    });
    expect(w.safeTx!.safeTxHash).toBe(onchain);

    const one = await sign(w.safeTx!.id, [owners[0]]);
    expect(one.status).toBe('signing');
    await sign(w.safeTx!.id, [owners[0]]); // the same owner again changes nothing
    expect((await executor.tick()).sent).toBe(0);

    // Someone who is not an owner cannot add to the count.
    const stranger = privateKeyToAccount(generatePrivateKey());
    const typed = safeTxTypedData(31337, safe, {
      to,
      value: parseEther('0.1'),
      data: '0x',
      nonce: 0n,
    });
    await http()
      .post(`/v1/safe/txs/${w.safeTx!.id}/signatures`)
      .send({ signature: await stranger.signTypedData(typed) })
      .expect(400);

    const two = await sign(w.safeTx!.id, [owners[1]]);
    expect(two.status).toBe('ready');
    expect(two.signatures).toHaveLength(2);

    await execute();
    const done = await get(w.id);
    expect(done.status).toBe('done');
    expect(done.safeTx!.status).toBe('executed');
    expect(await publicClient.getBalance({ address: to })).toBe(
      parseEther('0.1'),
    );
    const [{ pending }] = await sql<{ pending: string }>(
      db.url,
      `SELECT coalesce(sum(amount), 0)::text AS pending FROM ledger_entries WHERE account = 'withdrawals:pending'`,
    );
    expect(pending).toBe('0');
    await expectReconciled();
  });

  it('rejects requests that fail the policy and holds nothing', async () => {
    const bob = await funded('bob', '3', false);
    const carol = await funded('carol', '0.01', false);
    const listed = await addAddress(bob.id);
    const before = await available(bob.id);

    const stranger = privateKeyToAccount(generatePrivateKey()).address;
    expect(failed(await withdraw(bob.id, stranger, eth('0.1')))).toEqual([
      'address_book',
    ]);
    expect(failed(await withdraw(bob.id, listed, eth('4')))).toEqual([
      'balance',
      'per_tx_limit',
      'travel_rule',
    ]);
    // Another customer's deposit address is a service address.
    await http()
      .post(`/v1/accounts/${bob.id}/addresses`)
      .send({ address: carol.depositAddress, label: 'carol' })
      .expect(400);

    await http()
      .post('/v1/sanctions')
      .send({ source: 'test', addresses: [listed] })
      .expect(201);
    expect(failed(await withdraw(bob.id, listed, eth('0.1')))).toEqual([
      'sanctions',
    ]);
    await http().delete(`/v1/sanctions/${listed}`).expect(204);

    // 0.2 ETH is 1,000,000 won: the Travel Rule needs the beneficiary.
    expect(failed(await withdraw(bob.id, listed, eth('0.2')))).toEqual([
      'travel_rule',
    ]);
    const named = await addAddress(bob.id, {
      beneficiaryName: 'Bob Kim',
      walletType: 'vasp',
      vaspName: 'Other Exchange',
    });
    const ok = await withdraw(bob.id, named, eth('0.2'), 'tr-1');
    expect(ok.status).toBe('queued');
    expect(ok.travelRule).toMatchObject({
      originator: 'bob',
      beneficiaryName: 'Bob Kim',
      walletType: 'vasp',
      vaspName: 'Other Exchange',
    });

    expect(await available(bob.id)).toBe(before - parseEther('0.2'));
    const rows = await sql<{ status: string }>(
      db.url,
      `SELECT status FROM withdrawals ORDER BY id`,
    );
    expect(rows.map((r) => r.status)).toEqual([
      'rejected',
      'rejected',
      'rejected',
      'rejected',
      'queued',
    ]);

    // The same requestId returns the first result; a different request under it is refused.
    const again = await http()
      .post('/v1/withdrawals')
      .send({
        accountId: bob.id,
        requestId: 'tr-1',
        assetId: ethId,
        to: named,
        amount: eth('0.2'),
      })
      .expect(200);
    expect(again.body.id).toBe(ok.id);
    await http()
      .post('/v1/withdrawals')
      .send({
        accountId: bob.id,
        requestId: 'tr-1',
        assetId: ethId,
        to: named,
        amount: eth('0.3'),
      })
      .expect(409);
  });

  it('keeps a new address unusable for the cooldown', async () => {
    const dan = await funded('dan', '1', false);
    await http().put('/v1/policy').send({ cooldownSec: 3600 }).expect(200);
    const to = await addAddress(dan.id);
    const w = await withdraw(dan.id, to, eth('0.1'));
    expect(failed(w)).toEqual(['cooldown']);
  });

  it('holds the daily limit under concurrent requests', async () => {
    const erin = await funded('erin', '2', false);
    const to = await addAddress(erin.id);
    await http()
      .put('/v1/policy')
      .send({ dailyLimitKrw: '1000000', structuringCount: 100 })
      .expect(200);
    // 0.05 ETH is 250,000 won: four fit in the day.
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        withdraw(erin.id, to, eth('0.05'), `day-${i}`),
      ),
    );
    const queued = results.filter((w) => w.status === 'queued');
    expect(queued).toHaveLength(4);
    expect(
      results
        .filter((w) => w.status === 'rejected')
        .every((w) => failed(w).join() === 'daily_limit'),
    ).toBe(true);
    expect(queued.map((w) => w.safeTx!.nonce).sort((x, y) => x - y)).toEqual([
      0, 1, 2, 3,
    ]);
  });

  it('sends split withdrawals to review, where an operator decides', async () => {
    const fay = await funded('fay', '1', false);
    const to = await addAddress(fay.id);
    // 300,000 + 300,000 + 400,000 won reaches the 1,000,000 won threshold in three steps.
    expect((await withdraw(fay.id, to, eth('0.06'))).status).toBe('queued');
    expect((await withdraw(fay.id, to, eth('0.06'))).status).toBe('queued');
    const third = await withdraw(fay.id, to, eth('0.08'));
    expect(third.status).toBe('review');
    expect(third.checks.find((c) => c.rule === 'structuring')?.outcome).toBe(
      'flag',
    );
    expect(third.safeTx).toBeNull();
    const held = await available(fay.id);

    const rejected = (
      await http()
        .post(`/v1/withdrawals/${third.id}/reject`)
        .send({ note: 'split transfer' })
        .expect(200)
    ).body;
    expect(rejected.status).toBe('rejected');
    expect(await available(fay.id)).toBe(held + parseEther('0.08'));

    const fourth = await withdraw(fay.id, to, eth('0.08'));
    expect(fourth.status).toBe('review');
    const approved = (
      await http()
        .post(`/v1/withdrawals/${fourth.id}/approve`)
        .send({ note: 'customer explained' })
        .expect(200)
    ).body;
    expect(approved).toMatchObject({
      status: 'queued',
      safeTx: { nonce: 2, status: 'signing' },
    });
    await http()
      .post(`/v1/withdrawals/${fourth.id}/approve`)
      .send({ note: 'twice' })
      .expect(409);
  });

  it('cancels a queued withdrawal by using up its nonce, and only then releases it', async () => {
    const gil = await funded('gil', '1');
    const to = await addAddress(gil.id);
    const a = await withdraw(gil.id, to, eth('0.1'));
    const b = await withdraw(gil.id, to, eth('0.1'));
    await sign(a.safeTx!.id);
    await sign(b.safeTx!.id);
    const held = await available(gil.id);

    const cancelling = (
      await http()
        .post(`/v1/withdrawals/${a.id}/cancel`)
        .send({ note: 'customer asked' })
        .expect(200)
    ).body as WithdrawalBody;
    expect(cancelling.status).toBe('cancelling');
    expect(cancelling.safeTx).toMatchObject({
      kind: 'cancel',
      nonce: 0,
      status: 'signing',
    });
    // The two signatures for the original could still execute it, so the amount stays held.
    expect(await available(gil.id)).toBe(held);

    // b sits at nonce 1 behind the cancel.
    await execute(2);
    expect((await get(b.id)).status).toBe('queued');

    await sign(cancelling.safeTx!.id);
    await execute();
    expect((await get(a.id)).status).toBe('cancelled');
    expect(await available(gil.id)).toBe(held + parseEther('0.1'));
    await execute();
    expect((await get(b.id)).status).toBe('done');
    expect(await publicClient.getBalance({ address: to })).toBe(
      parseEther('0.1'),
    );

    // The original's signatures are worthless now: nonce 0 is gone.
    const sigs = await sql<{ signer: string; signature: string }>(
      db.url,
      `SELECT signer, signature FROM safe_signatures WHERE safe_tx_id = ${a.safeTx!.id}`,
    );
    await expect(
      publicClient.call({
        to: safe,
        data: execTransactionData(
          { to, value: parseEther('0.1'), data: '0x', nonce: 0n },
          packSignatures(sigs),
        ),
      }),
    ).rejects.toThrow();
    await expectReconciled();
  });

  it('stops a signed withdrawal whose address was sanctioned after approval', async () => {
    const hana = await funded('hana', '1');
    const to = await addAddress(hana.id);
    const w = await withdraw(hana.id, to, eth('0.1'));
    expect((await sign(w.safeTx!.id)).status).toBe('ready');

    await http()
      .post('/v1/sanctions')
      .send({ source: 'test', addresses: [to] })
      .expect(201);
    await executor.tick();
    const stopped = await get(w.id);
    expect(stopped.status).toBe('cancelling');
    expect(stopped.reason).toMatch(/sanctions list/);
    expect(stopped.safeTx).toMatchObject({ kind: 'cancel', nonce: 0 });

    await sign(stopped.safeTx!.id);
    await execute();
    expect((await get(w.id)).status).toBe('cancelled');
    expect(await publicClient.getBalance({ address: to })).toBe(0n);
    await expectReconciled();
  });

  it('waits while the treasury lacks the funds, then executes', async () => {
    const ian = await funded('ian', '1', false); // credited, not swept yet
    const to = await addAddress(ian.id);
    const w = await withdraw(ian.id, to, eth('0.1'));
    await sign(w.safeTx!.id);

    expect((await executor.tick()).sent).toBe(0);
    expect((await get(w.id)).safeTx!.error).toMatch(/simulation failed: GS013/);

    for (let i = 0; i < 4; i++) {
      await sweeper.tick();
      await mine(2);
    }
    await execute();
    expect((await get(w.id)).status).toBe('done');
    await expectReconciled();
  });

  it('settles a withdrawal that an owner executed outside the service', async () => {
    const jun = await funded('jun', '1');
    const to = await addAddress(jun.id);
    const w = await withdraw(jun.id, to, eth('0.1'));
    await sign(w.safeTx!.id);
    const sigs = await sql<{ signer: string; signature: string }>(
      db.url,
      `SELECT signer, signature FROM safe_signatures WHERE safe_tx_id = ${w.safeTx!.id}`,
    );
    const hash = await wallet.sendTransaction({
      to: safe,
      data: execTransactionData(
        { to, value: parseEther('0.1'), data: '0x', nonce: 0n },
        packSignatures(sigs),
      ),
    });
    await publicClient.waitForTransactionReceipt({ hash });
    await mine(2);

    await executor.tick();
    const done = await get(w.id);
    expect(done.status).toBe('done');
    expect(done.safeTx!.execTx).toBeNull(); // the service sent nothing
    await expectReconciled();
  });

  it('requeues a withdrawal whose nonce was used by a transaction outside the service', async () => {
    const kim = await funded('kim', '1');
    const to = await addAddress(kim.id);
    const w = await withdraw(kim.id, to, eth('0.1'));
    await sign(w.safeTx!.id);

    // The owners use nonce 0 for something else, straight on the Safe.
    const other = {
      to: safe,
      value: 0n,
      data: '0x' as Hex,
      nonce: 0n,
    };
    const typed = safeTxTypedData(31337, safe, other);
    const sigs = await Promise.all(
      owners.slice(0, 2).map(async (o) => ({
        signer: o.address,
        signature: await o.signTypedData(typed),
      })),
    );
    const hash = await wallet.sendTransaction({
      to: safe,
      data: execTransactionData(other, packSignatures(sigs)),
    });
    await publicClient.waitForTransactionReceipt({ hash });
    await mine(2);

    await executor.tick();
    const moved = await get(w.id);
    expect(moved.status).toBe('queued');
    expect(moved.safeTx).toMatchObject({ nonce: 1, status: 'signing' });
    await sign(moved.safeTx!.id);
    await execute();
    expect((await get(w.id)).status).toBe('done');
    await expectReconciled();
  });

  it('resends the stored execTransaction when the node loses it', async () => {
    const lee = await funded('lee', '1');
    const to = await addAddress(lee.id);
    const w = await withdraw(lee.id, to, eth('0.1'));
    await sign(w.safeTx!.id);
    await pauseIntervalMining(async () => {
      expect((await executor.tick()).sent).toBe(1);
      const sent = (await get(w.id)).safeTx!;
      await testClient.dropTransaction({ hash: sent.execTx as Hash });
      await new Promise((r) => setTimeout(r, 600));
      await executor.tick();
      await mine(2);
      expect((await get(w.id)).safeTx!.execTx).toBe(sent.execTx);
    });
    await execute();
    expect((await get(w.id)).status).toBe('done');
    await expectReconciled();
  });

  it('pays a token withdrawal with a transfer call from the Safe', async () => {
    const token = await deployToken();
    const asset = (
      await http()
        .post('/v1/assets')
        .send({ contract: token, sweepMin: '1000000' })
        .expect(201)
    ).body;
    await http()
      .put(`/v1/assets/${asset.id}/price`)
      .send({ krw: '1400' })
      .expect(200);
    const acct = (
      await http().post('/v1/accounts').send({ externalId: 'tok' }).expect(201)
    ).body;
    await mint(token, acct.depositAddress, 500_000_000n); // 500 TUSD
    await mine(2);
    await scanner.tick();
    await scanner.tick();
    for (let i = 0; i < 6; i++) {
      await sweeper.tick();
      await mine(2);
    }
    expect(await tokenBalance(token, safe)).toBe(500_000_000n);

    const to = await addAddress(acct.id);
    const res = await http()
      .post('/v1/withdrawals')
      .send({
        accountId: acct.id,
        requestId: 'tok-1',
        assetId: asset.id,
        to,
        amount: '120000000', // 120 TUSD, 168,000 won
      })
      .expect(201);
    expect(res.body).toMatchObject({ status: 'queued', krwValue: '168000' });
    await sign(res.body.safeTx.id);
    await execute();
    expect((await get(res.body.id)).status).toBe('done');
    expect(await tokenBalance(token, to)).toBe(120_000_000n);
    expect(await tokenBalance(token, safe)).toBe(380_000_000n);
    await expectReconciled();
  });

  it('refuses a withdrawal while the treasury Safe is not deployed', async () => {
    const keys = freshKeys();
    const fresh = await createTestDb();
    const other = await boot(fresh.url, {
      WORKERS: 'false',
      DEPOSIT_XPUB: keys.xpub,
      MASTER_MNEMONIC: keys.mnemonic,
    });
    const call = () => request(other.getHttpServer());
    try {
      const acct = (
        await call().post('/v1/accounts').send({ externalId: 'x' }).expect(201)
      ).body;
      await call()
        .post('/v1/withdrawals')
        .send({
          accountId: acct.id,
          requestId: 'r',
          assetId: 1,
          to: owners[0].address,
          amount: '1',
        })
        .expect(503);
      expect((await call().get('/v1/safe').expect(200)).body).toMatchObject({
        deployed: false,
        queue: [],
      });
    } finally {
      await other.close();
      await fresh.drop();
    }
  });
});
