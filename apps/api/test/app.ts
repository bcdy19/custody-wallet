import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import pg from 'pg';
import { english, generateMnemonic } from 'viem/accounts';
import { depositXpub, masterFromMnemonic } from '../src/keys/hd.js';
import { AppModule } from '../src/app.module.js';

// Boots the whole app against the given database. env overrides are applied for this boot only.
export async function boot(
  url: string,
  env: Record<string, string | undefined> = {},
): Promise<INestApplication> {
  const saved = { ...process.env };
  Object.assign(process.env, { DATABASE_URL: url }, env);
  for (const [k, v] of Object.entries(env))
    if (v === undefined) delete process.env[k];
  try {
    const mod = await Test.createTestingModule({
      imports: [AppModule.forRoot()],
    }).compile();
    const app = mod.createNestApplication();
    await app.init();
    return app;
  } finally {
    process.env = saved;
  }
}

export async function sql<T = Record<string, unknown>>(
  url: string,
  text: string,
): Promise<T[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(text)).rows as T[];
  } finally {
    await c.end();
  }
}

// A new HD key per test, so deposit addresses never carry balances from earlier runs on the same chain.
export function freshKeys(): { mnemonic: string; xpub: string } {
  const mnemonic = generateMnemonic(english);
  return { mnemonic, xpub: depositXpub(masterFromMnemonic(mnemonic)) };
}
