import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { parseEther, type Address, type Hash } from 'viem';
import { ScannerService } from '../src/deposits/scanner.service.js';
import { addressFromXpub } from '../src/keys/hd.js';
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
} from './chain.js';
import { createTestDb } from './testdb.js';

describe('sweeps', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: INestApplication;
  let env: Record<string, string>;
  let scanner: ScannerService;
  let sweeper: SweeperService;
  let token: Address;
  let gas: Address;
  let treasury: Address;

  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    const keys = freshKeys();
    env = {
      WORKERS: 'false',
      CONFIRMATIONS: '2',
      RESEND_AFTER_MS: '500',
      DEPOSIT_XPUB: keys.xpub,
      MASTER_MNEMONIC: keys.mnemonic,
    };
    db = await createTestDb();
    app = await boot(db.url, env);
    scanner = app.get(ScannerService);
    sweeper = app.get(SweeperService);
    token = await deployToken();
    await http()
      .post('/v1/assets')
      .send({ contract: token, sweepMin: '1000000' })
      .expect(201);
    ({ gas, treasury } = (await http().get('/v1/wallets').expect(200)).body);

    // The operator funds the gas wallet and books it.
    const funding = await sendEth(gas, parseEther('1'));
    await mine(2);
    await http()
      .post('/v1/wallets/gas/fundings')
      .send({ txHash: funding })
      .expect(201);
    await http()
      .post('/v1/wallets/gas/fundings')
      .send({ txHash: funding })
      .expect(200);
    await scanner.tick();
  });
  afterEach(async () => {
    await app?.close();
    await db.drop();
  });

  async function deposit(
    externalId: string,
    how: (to: string) => Promise<Hash>,
  ) {
    const acct = (
      await http().post('/v1/accounts').send({ externalId }).expect(201)
    ).body;
    await how(acct.depositAddress);
    await mine(2);
    await scanner.tick();
    await scanner.tick();
    return acct as { id: number; depositAddress: Address };
  }

  // Runs the sweeper, mining between rounds, until no sweep is open.
  async function sweepUntilSettled(rounds = 6): Promise<void> {
    for (let i = 0; i < rounds; i++) {
      await sweeper.tick();
      const open = await sql<{ n: number }>(
        db.url,
        `SELECT count(*)::int AS n FROM sweeps WHERE status IN ('topup_sent', 'sweep_sent')`,
      );
      if (i > 0 && open[0].n === 0) return;
      await mine(2);
    }
  }

  async function expectReconciled(): Promise<void> {
    const { body } = await http().get('/v1/reconciliation').expect(200);
    const off = (body.wallets as { diff: string }[]).filter(
      (w) => w.diff !== '0',
    );
    expect(off).toEqual([]);
  }

  const sweeps = () =>
    sql<{
      status: string;
      asset: string;
      amount: string;
      topup_tx: string | null;
    }>(
      db.url,
      `SELECT s.status, a.symbol AS asset, s.amount::text, s.topup_tx FROM sweeps s
       JOIN assets a ON a.id = s.asset_id ORDER BY s.id`,
    );

  it('tops up gas and moves a token deposit to the treasury', async () => {
    const acct = await deposit('alice', (to) => mint(token, to, 50_000_000n));
    await sweepUntilSettled();

    expect(await sweeps()).toMatchObject([
      { status: 'done', asset: 'TUSD', amount: '50000000' },
    ]);
    expect((await sweeps())[0].topup_tx).not.toBeNull();
    expect(await tokenBalance(token, treasury)).toBe(50_000_000n);
    expect(await tokenBalance(token, acct.depositAddress)).toBe(0n);
    // Moving funds between the service's own wallets does not change what the customer is owed.
    const { body } = await http()
      .get(`/v1/accounts/${acct.id}/balances`)
      .expect(200);
    expect(body.balances).toContainEqual({
      asset: 'TUSD',
      decimals: 6,
      amount: '50000000',
    });
    // The scanner reads the top-up's block too; it is not a customer deposit.
    await mine(2);
    await scanner.tick();
    await scanner.tick();
    const after = await http()
      .get(`/v1/accounts/${acct.id}/balances`)
      .expect(200);
    expect(after.body.balances).toContainEqual({
      asset: 'ETH',
      decimals: 18,
      amount: '0',
    });
    expect(
      await sql(db.url, `SELECT count(*)::int AS n FROM deposits`),
    ).toEqual([{ n: 1 }]);
    await expectReconciled();
  });

  it('moves an ETH deposit to the treasury, keeping the gas it needs', async () => {
    await deposit('bob', (to) => sendEth(to, parseEther('0.5')));
    await sweepUntilSettled();
    const [s] = await sweeps();
    expect(s).toMatchObject({ status: 'done', asset: 'ETH', topup_tx: null });
    expect(BigInt(s.amount)).toBeLessThan(parseEther('0.5'));
    expect(await publicClient.getBalance({ address: treasury })).toBe(
      BigInt(s.amount),
    );
    await expectReconciled();
  });

  it('resends the stored top-up when the node loses it, without signing another', async () => {
    await deposit('carol', (to) => mint(token, to, 5_000_000n));
    await pauseIntervalMining(async () => {
      await sweeper.tick();
      const [{ topup_tx }] = await sweeps();
      await testClient.dropTransaction({ hash: topup_tx as Hash });
      await new Promise((r) => setTimeout(r, 600));
      await sweeper.tick(); // no receipt and RESEND_AFTER_MS passed: the same bytes go out again
      await mine(2);
      expect((await sweeps())[0].topup_tx).toBe(topup_tx);
    });
    await sweepUntilSettled();
    expect(await sweeps()).toMatchObject([{ status: 'done' }]);
    expect(await publicClient.getTransactionCount({ address: gas })).toBe(1);
    await expectReconciled();
  });

  it('leaves unconfirmed deposits and amounts below the minimum where they are', async () => {
    await deposit('dave', (to) => mint(token, to, 400_000n)); // 0.4 TUSD, minimum is 1
    const acct = (
      await http().post('/v1/accounts').send({ externalId: 'erin' }).expect(201)
    ).body;
    await mint(token, acct.depositAddress, 9_000_000n);
    await mine();
    await scanner.tick(); // seen, not yet credited
    expect((await sweeper.tick()).planned).toBe(0);
    expect(await sweeps()).toEqual([]);
  });

  it('pays token gas only from ETH on the books, not from funds the ledger does not know', async () => {
    // ETH lands on the next deposit address before it is handed out, so it is never credited.
    const next = addressFromXpub(env.DEPOSIT_XPUB, 0);
    await sendEth(next, parseEther('1'));
    await mine();
    await scanner.tick();
    const acct = await deposit('grace', (to) => mint(token, to, 8_000_000n));
    expect(acct.depositAddress).toBe(next.toLowerCase());

    await sweepUntilSettled();
    const [s] = await sweeps();
    expect(s).toMatchObject({ status: 'done', asset: 'TUSD' });
    expect(s.topup_tx).not.toBeNull();
    const { body } = await http().get('/v1/reconciliation').expect(200);
    const off = (
      body.wallets as { account: string; asset: string; diff: string }[]
    ).filter((w) => w.diff !== '0');
    expect(off).toEqual([
      {
        account: `wallet:${next.toLowerCase()}`,
        asset: 'ETH',
        ledger: expect.any(String),
        chain: expect.any(String),
        diff: parseEther('1').toString(),
      },
    ]);
  });

  it('runs one sweeper at a time across instances', async () => {
    await deposit('frank', (to) => mint(token, to, 3_000_000n));
    const other = await boot(db.url, env);
    try {
      const [a, b] = await Promise.all([
        sweeper.tick(),
        other.get(SweeperService).tick(),
      ]);
      expect(a.planned + b.planned).toBe(1);
      expect(await sweeps()).toHaveLength(1);
    } finally {
      await other.close();
    }
  });

  it('backs off an address whose sweeps keep failing', async () => {
    const acct = await deposit('dave', (to) => sendEth(to, parseEther('0.4')));
    // Two failures in a row, the last one just now: the address waits 60s before the next try.
    await sql(
      db.url,
      `INSERT INTO sweeps (deposit_address_id, asset_id, amount, status, error, updated_at)
       SELECT d.id, a.id, 1, 'failed', 'sweep transaction reverted', now()
       FROM deposit_addresses d, assets a, generate_series(1, 2)
       WHERE d.address = '${acct.depositAddress.toLowerCase()}' AND a.contract IS NULL`,
    );
    await sweeper.tick();
    expect((await sweeps()).map((s) => s.status)).toEqual(['failed', 'failed']);

    await sql(
      db.url,
      `UPDATE sweeps SET updated_at = now() - interval '61 seconds'`,
    );
    await sweepUntilSettled();
    expect((await sweeps()).map((s) => s.status)).toEqual([
      'failed',
      'failed',
      'done',
    ]);
  });
});
