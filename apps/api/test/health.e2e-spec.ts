import request from 'supertest';
import { boot, sql } from './app.js';
import { createTestDb } from './testdb.js';

describe('health and chain binding', () => {
  let db: Awaited<ReturnType<typeof createTestDb>>;

  beforeEach(async () => {
    db = await createTestDb();
  });
  afterEach(async () => {
    await db.drop();
  });

  it('binds the database to the chain and reports it', async () => {
    const app = await boot(db.url);
    const res = await request(app.getHttpServer()).get('/healthz').expect(200);
    expect(res.body).toMatchObject({ chainId: 31337, db: 'ok' });
    expect(BigInt(res.body.block)).toBeGreaterThanOrEqual(0n);
    await app.close();

    expect(await sql(db.url, 'SELECT chain_id FROM network')).toEqual([
      { chain_id: '31337' },
    ]);
  });

  it('refuses to start against a database bound to another chain', async () => {
    await sql(
      db.url,
      'INSERT INTO network (id, chain_id) VALUES (1, 11155111)',
    );
    await expect(boot(db.url)).rejects.toThrow(
      'database belongs to chain 11155111, but the RPC is chain 31337',
    );
  });
});
