import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
  addressFromXpub,
  depositXpub,
  devMaster,
  masterFromMnemonic,
} from '../src/keys/hd.js';
import { boot, freshKeys, sql } from './app.js';
import { createTestDb } from './testdb.js';

describe('accounts and deposit addresses', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;
  let app: INestApplication;

  beforeEach(async () => {
    db = await createTestDb();
    app = await boot(db.url);
  });
  afterEach(async () => {
    await app?.close();
    await db.drop();
  });

  const create = (externalId: string) =>
    request(app.getHttpServer()).post('/v1/accounts').send({ externalId });

  it('creates an account once per externalId', async () => {
    const first = await create('user-1').expect(201);
    expect(first.body).toMatchObject({ externalId: 'user-1', hdIndex: 0 });
    expect(first.body.depositAddress).toBe(
      addressFromXpub(depositXpub(devMaster()), 0).toLowerCase(),
    );

    const again = await create('user-1').expect(200);
    expect(again.body).toEqual(first.body);
    await request(app.getHttpServer())
      .get(`/v1/accounts/${first.body.id}`)
      .expect(200, first.body);
  });

  it('rejects a malformed externalId', async () => {
    await create('').expect(400);
    await create('has space').expect(400);
    await request(app.getHttpServer())
      .post('/v1/accounts')
      .send({})
      .expect(400);
  });

  it('hands out gapless indexes under concurrent creates', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `concurrent-${i}`);
    const results = await Promise.all(ids.map((id) => create(id)));
    expect(results.every((r) => r.status === 201)).toBe(true);
    const indexes = results
      .map((r) => r.body.hdIndex as number)
      .sort((a, b) => a - b);
    expect(indexes).toEqual(Array.from({ length: 20 }, (_, i) => i));
    expect(await sql(db.url, 'SELECT next_index FROM hd_root')).toEqual([
      { next_index: 20 },
    ]);
  });

  it('creates one account when the same externalId arrives many times at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => create('same')),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.depositAddress)).size).toBe(1);
    // The losing transactions rolled back their index, so the counter moved once.
    expect(await sql(db.url, 'SELECT next_index FROM hd_root')).toEqual([
      { next_index: 1 },
    ]);
    expect((await create('next').expect(201)).body.hdIndex).toBe(1);
  });

  it('refuses to start with a different xpub than the one the database was set up with', async () => {
    await create('user-1').expect(201);
    await app.close();
    const other = depositXpub(
      masterFromMnemonic(
        'test test test test test test test test test test test junk',
      ),
    );
    await expect(boot(db.url, { DEPOSIT_XPUB: other })).rejects.toThrow(
      /different DEPOSIT_XPUB/,
    );
    app = await boot(db.url);
  });

  it('refuses a master key that is not the one behind the xpub', async () => {
    const fresh = await createTestDb();
    try {
      await expect(
        boot(fresh.url, {
          DEPOSIT_XPUB: freshKeys().xpub,
          MASTER_MNEMONIC: freshKeys().mnemonic,
        }),
      ).rejects.toThrow(/not the key behind DEPOSIT_XPUB/);
    } finally {
      await fresh.drop();
    }
  });
});
