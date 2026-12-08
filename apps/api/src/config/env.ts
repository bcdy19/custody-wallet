import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z
    .string()
    .default('postgresql://custody:custody@127.0.0.1:54350/custody_wallet'),
  RPC_URL: z.url().default('http://127.0.0.1:8547'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().positive().default(3100),
  // Extended public key at m/44'/60'/0'/0. Optional only on the local Anvil chain (a dev key is used).
  DEPOSIT_XPUB: z.string().startsWith('xpub').optional(),
  // Background loops (deposit scanner and the ones that follow). Tests turn them off and drive them.
  WORKERS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  CONFIRMATIONS: z.coerce.number().int().min(1).default(3),
  SCAN_INTERVAL_MS: z.coerce.number().int().positive().default(1000),
  // First block to scan on a fresh database; the current head when unset.
  SCAN_FROM: z.coerce.bigint().optional(),
  // Master key the sweeper signs with (deposit addresses and the gas wallet derive from it). Only the
  // sweeper needs it; without it, on chains other than Anvil, sweeping is off.
  MASTER_MNEMONIC: z.string().optional(),
  // Or the mnemonic encrypted in a keystore file (make sepolia-keys), opened with KEYSTORE_PASSWORD.
  MASTER_KEYSTORE: z.string().optional(),
  KEYSTORE_PASSWORD: z.string().optional(),
  // The treasury Safe: sweeps go to it and withdrawals are paid from it. On Anvil, when unset, a 2-of-3
  // Safe owned by development accounts 1-3 (make dev-safe deploys it).
  TREASURY_ADDRESS: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/)
    .optional(),
  SWEEP_INTERVAL_MS: z.coerce.number().int().positive().default(3000),
  // Resend a stored transaction that has no receipt after this long.
  RESEND_AFTER_MS: z.coerce.number().int().positive().default(30_000),
  EXECUTE_INTERVAL_MS: z.coerce.number().int().positive().default(3000),
  // How long the gas wallet stays with an instance that stopped renewing it.
  LEASE_TTL_MS: z.coerce.number().int().positive().default(30_000),
});

export type Env = z.infer<typeof schema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`invalid environment: ${issues}`);
  }
  return parsed.data;
}
