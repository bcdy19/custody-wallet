import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { parseEther, type Address } from 'viem';
import { ScannerService } from '../src/deposits/scanner.service.js';
import { boot, freshKeys, sql } from './app.js';
import {
  deployToken,
  mine,
  mint,
  publicClient,
  sendEth,
  testClient,
  tokenBalance,
} from './chain.js';
import { createTestDb } from './testdb.js';

describe('deposits', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: INestApplication;
  let scanner: ScannerService;
  let token: Address;
  let env: Record<string, string>;

  beforeEach(async () => {
    env = {
      WORKERS: 'false',
      CONFIRMATIONS: '3',
      DEPOSIT_XPUB: freshKeys().xpub,
    };
    db = await createTestDb();
    app = await boot(db.url, env);
    scanner = app.get(ScannerService);
    token = await deployToken();
    await request(app.getHttpServer())
      .post('/v1/assets')
      .send({ contract: token })
      .expect(201);
    await scanner.tick(); // starts at the current head
  });
  afterEach(async () => {
    await app?.close();
    await db.drop();
  });

  const http = () => request(app.getHttpServer());
  const newAccount = async (externalId: string) =>
    (await http().post('/v1/accounts').send({ externalId }).expect(201))
      .body as {
      id: number;
      depositAddress: string;
    };
  const balances = async (id: number) => {
    const { body } = await http()
      .get(`/v1/accounts/${id}/balances`)
      .expect(200);
    return Object.fromEntries(
      (body.balances as { asset: string; amount: string }[]).map((b) => [
        b.asset,
        b.amount,
      ]),
    );
  };
  const deposits = async (accountId: number) =>
    (await http().get(`/v1/deposits?accountId=${accountId}`).expect(200)).body
      .deposits as {
      status: string;
      asset: string;
      amount: string;
    }[];

  it('credits ETH and token deposits once they are deep enough', async () => {
    const acct = await newAccount('alice');
    await sendEth(acct.depositAddress, parseEther('1.5'));
    await mint(token, acct.depositAddress, 250_000_000n);
    await mine();

    const first = await scanner.tick();
    expect(first.found).toBe(2);
    expect((await deposits(acct.id)).map((d) => d.status)).toEqual([
      'pending',
      'pending',
    ]);
    expect(await balances(acct.id)).toEqual({ ETH: '0', TUSD: '0' });

    await mine(2);
    expect((await scanner.tick()).confirmed).toBe(2);
    expect(await balances(acct.id)).toEqual({
      ETH: parseEther('1.5').toString(),
      TUSD: '250000000',
    });

    // The ledger's view of the deposit address matches the chain.
    const wallet = await sql<{ symbol: string; sum: string }>(
      db.url,
      `SELECT a.symbol, sum(e.amount)::text AS sum FROM ledger_entries e JOIN assets a ON a.id = e.asset_id
       WHERE e.account = 'wallet:${acct.depositAddress}' GROUP BY a.symbol ORDER BY a.symbol`,
    );
    expect(wallet).toEqual([
      {
        symbol: 'ETH',
        sum: (
          await publicClient.getBalance({
            address: acct.depositAddress as Address,
          })
        ).toString(),
      },
      {
        symbol: 'TUSD',
        sum: (await tokenBalance(token, acct.depositAddress)).toString(),
      },
    ]);
  });

  it('drops a deposit whose block leaves the chain before it is credited, and credits it once when it is included again', async () => {
    const acct = await newAccount('bob');
    const snapshot = await testClient.snapshot();
    await sendEth(acct.depositAddress, parseEther('2'));
    await mine();
    await scanner.tick();
    expect((await deposits(acct.id)).map((d) => d.status)).toEqual(['pending']);

    await testClient.revert({ id: snapshot });
    await mine(2); // a different chain of the same height and one more
    expect((await scanner.tick()).reorged).toBe(1);
    expect((await deposits(acct.id)).map((d) => d.status)).toEqual(['reorged']);

    await sendEth(acct.depositAddress, parseEther('2'));
    await mine(3);
    await scanner.tick();
    await scanner.tick();
    expect((await deposits(acct.id)).map((d) => d.status).sort()).toEqual([
      'confirmed',
      'reorged',
    ]);
    expect((await balances(acct.id)).ETH).toBe(parseEther('2').toString());
  });

  it('reverses a credited deposit whose block leaves the chain', async () => {
    const acct = await newAccount('carol');
    const snapshot = await testClient.snapshot();
    await mint(token, acct.depositAddress, 70_000_000n);
    await mine(3);
    await scanner.tick();
    expect((await balances(acct.id)).TUSD).toBe('70000000');

    await testClient.revert({ id: snapshot });
    await mine(5);
    expect((await scanner.tick()).reorged).toBe(1);
    expect((await deposits(acct.id)).map((d) => d.status)).toEqual([
      'reversed',
    ]);
    expect((await balances(acct.id)).TUSD).toBe('0');
    expect(await sql(db.url, `SELECT kind FROM journals ORDER BY id`)).toEqual([
      { kind: 'deposit' },
      { kind: 'deposit_reversal' },
    ]);
  });

  it('records each deposit once when two scanners run at the same time', async () => {
    const other = await boot(db.url, env);
    try {
      const acct = await newAccount('dave');
      await sendEth(acct.depositAddress, parseEther('0.3'));
      await mine(3);
      await Promise.all([scanner.tick(), other.get(ScannerService).tick()]);
      await Promise.all([scanner.tick(), other.get(ScannerService).tick()]);
      expect(await deposits(acct.id)).toHaveLength(1);
      expect(
        await sql(db.url, `SELECT count(*)::int AS n FROM journals`),
      ).toEqual([{ n: 1 }]);
      expect((await balances(acct.id)).ETH).toBe(parseEther('0.3').toString());
    } finally {
      await other.close();
    }
  });

  it('refuses unbalanced journals and changes to posted entries', async () => {
    await expect(
      sql(
        db.url,
        `BEGIN;
         INSERT INTO journals (kind, ref) VALUES ('test', 'one-sided');
         INSERT INTO ledger_entries (journal_id, account, asset_id, amount)
           VALUES (currval('journals_id_seq'), 'wallet:0x00', 1, 5);
         COMMIT;`,
      ),
    ).rejects.toThrow(/does not balance/);

    await sql(
      db.url,
      `BEGIN;
       INSERT INTO journals (kind, ref) VALUES ('test', 'balanced');
       INSERT INTO ledger_entries (journal_id, account, asset_id, amount) VALUES
         (currval('journals_id_seq'), 'wallet:0x00', 1, 5),
         (currval('journals_id_seq'), 'customer:1', 1, -5);
       COMMIT;`,
    );
    await expect(
      sql(db.url, `UPDATE ledger_entries SET amount = 6 WHERE amount = 5`),
    ).rejects.toThrow(/append-only/);
    await expect(sql(db.url, `DELETE FROM journals`)).rejects.toThrow(
      /append-only/,
    );
  });
});
