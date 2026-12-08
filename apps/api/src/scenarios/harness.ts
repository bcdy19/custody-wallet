// Runs the built API (node dist/main.js) as real processes against a fresh database and the local
// Anvil chain, so faults can be injected from outside: SIGKILL, mempool drops, reorgs, Safe
// transactions sent around the service.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  type Address,
  type Hex,
} from 'viem';
import {
  english,
  generateMnemonic,
  generatePrivateKey,
  mnemonicToAccount,
  privateKeyToAccount,
} from 'viem/accounts';
import { foundry } from 'viem/chains';
import { depositXpub, masterFromMnemonic } from '../keys/hd.js';
import { ensureSafe } from '../safe/deploy.js';
import {
  DEV_MNEMONIC,
  DEV_OWNERS,
  DEV_THRESHOLD,
  devSaltNonce,
} from '../safe/safe.js';

const API_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REPO_DIR = join(API_DIR, '..', '..');
const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8547';
const ADMIN_URL =
  process.env.SCENARIO_DATABASE_URL ??
  'postgresql://custody:custody@127.0.0.1:54350/custody_wallet';

const chain = { ...foundry, id: 31337 };
export const client = createPublicClient({ chain, transport: http(RPC) });
export const anvil = createTestClient({
  chain,
  mode: 'anvil',
  transport: http(RPC),
});
// Anvil account 4 pays for deployments and deposits; accounts 1-3 own the treasury Safe.
export const funder = mnemonicToAccount(DEV_MNEMONIC, { addressIndex: 4 });
export const wallet = createWalletClient({
  chain,
  transport: http(RPC),
  account: funder,
});
export const owners = [1, 2, 3].map((i) =>
  mnemonicToAccount(DEV_MNEMONIC, { addressIndex: i }),
);

// Empties the node's mempool, like a node restart.
export async function dropAllTransactions(): Promise<void> {
  await anvil.request({ method: 'anvil_dropAllTransactions' } as never);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const randomAddress = (): Address =>
  privateKeyToAccount(generatePrivateKey()).address;

export async function waitFor<T>(
  what: string,
  fn: () => Promise<T | undefined | null | false>,
  timeoutMs = 90_000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error(`timed out waiting for ${what}`);
    await sleep(400);
  }
}

// Steps with the time since the start, checks, and numbers, written out as markdown.
export class Report {
  readonly started = Date.now();
  readonly steps: { t: number; text: string }[] = [];
  readonly checks: { ok: boolean; text: string }[] = [];
  readonly numbers: [string, string][] = [];
  error?: string;

  step(text: string): void {
    this.steps.push({ t: Date.now() - this.started, text });
    console.log(`  ${secs(Date.now() - this.started)}  ${text}`);
  }

  check(ok: boolean, text: string): void {
    this.checks.push({ ok, text });
    console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${text}`);
  }

  get passed(): boolean {
    return (
      !this.error && this.checks.length > 0 && this.checks.every((c) => c.ok)
    );
  }

  markdown(meta: {
    name: string;
    title: string;
    about: string;
    setup: string;
  }): string {
    const lines = [
      `# ${meta.name}: ${meta.title}`,
      '',
      meta.about,
      '',
      `- 결과: **${this.passed ? '통과' : '실패'}**`,
      `- 실행: \`make scenario-${meta.name}\` (${new Date(this.started).toISOString().slice(0, 16).replace('T', ' ')} UTC, 로컬 Anvil, ${meta.setup})`,
      `- 걸린 시간: ${secs(Date.now() - this.started)}`,
      '',
      '## 진행',
      '',
      '| 시각 | 한 일 |',
      '| --- | --- |',
      ...this.steps.map((s) => `| ${secs(s.t)} | ${s.text} |`),
      '',
      '## 확인한 것',
      '',
      ...this.checks.map((c) => `- ${c.ok ? '✅' : '❌'} ${c.text}`),
    ];
    if (this.error) lines.push(`- ❌ 중단: ${this.error}`);
    lines.push('', '## 숫자', '', '| 항목 | 값 |', '| --- | --- |');
    lines.push(...this.numbers.map(([k, v]) => `| ${k} | ${v} |`), '');
    return lines.join('\n');
  }
}

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

export class Api {
  constructor(
    readonly label: string,
    readonly url: string,
    readonly proc: ChildProcess,
  ) {}

  get pid(): number {
    return this.proc.pid!;
  }

  get alive(): boolean {
    return this.proc.exitCode === null && this.proc.signalCode === null;
  }

  async call<T = any>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: T }> {
    const res = await fetch(`${this.url}${path}`, {
      method,
      headers:
        body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : {}) as T };
  }

  async get<T = any>(path: string): Promise<T> {
    const r = await this.call<T>('GET', path);
    if (r.status !== 200)
      throw new Error(`GET ${path}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  async send<T = any>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const r = await this.call<T>(method, path, body);
    if (r.status >= 300)
      throw new Error(
        `${method} ${path}: ${r.status} ${JSON.stringify(r.body)}`,
      );
    return r.body;
  }

  kill(signal: NodeJS.Signals = 'SIGKILL'): Promise<void> {
    return new Promise((resolve) => {
      if (!this.alive) return resolve();
      this.proc.once('exit', () => resolve());
      this.proc.kill(signal);
    });
  }
}

let nextPort = 3200;

// One scenario's world: its own database, HD key, treasury Safe and API processes.
export class World {
  readonly report = new Report();
  readonly apis: Api[] = [];
  readonly mnemonic = generateMnemonic(english);
  readonly xpub = depositXpub(masterFromMnemonic(this.mnemonic));
  readonly dbName: string;
  readonly dbUrl: string;
  safe!: Address;
  gas!: Address;

  constructor(readonly name: string) {
    this.dbName = `scenario_${name.replace(/-/g, '_')}`;
    const url = new URL(ADMIN_URL);
    url.pathname = `/${this.dbName}`;
    this.dbUrl = url.toString();
  }

  // The database is kept afterwards (dropped at the next run) so it can be inspected.
  async setup(): Promise<void> {
    const admin = new pg.Client({ connectionString: ADMIN_URL });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${this.dbName} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${this.dbName}`);
    await admin.end();
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: API_DIR,
      env: { ...process.env, DATABASE_URL: this.dbUrl },
      stdio: 'pipe',
    });
    this.safe = await ensureSafe(
      wallet,
      client,
      DEV_OWNERS,
      DEV_THRESHOLD,
      devSaltNonce(this.xpub),
    );
  }

  async start(label: string, env: Record<string, string> = {}): Promise<Api> {
    const port = nextPort++;
    mkdirSync(join(REPO_DIR, 'scenario-logs'), { recursive: true });
    const log = createWriteStream(
      join(REPO_DIR, 'scenario-logs', `${this.name}-${label}.log`),
    );
    const proc = spawn('node', [join(API_DIR, 'dist', 'main.js')], {
      cwd: API_DIR,
      env: {
        ...process.env,
        DATABASE_URL: this.dbUrl,
        RPC_URL: RPC,
        PORT: String(port),
        DEPOSIT_XPUB: this.xpub,
        MASTER_MNEMONIC: this.mnemonic,
        WORKERS: 'true',
        CONFIRMATIONS: '2',
        SCAN_INTERVAL_MS: '300',
        SWEEP_INTERVAL_MS: '700',
        EXECUTE_INTERVAL_MS: '700',
        RESEND_AFTER_MS: '3000',
        LEASE_TTL_MS: '6000',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    proc.stdout!.pipe(log);
    proc.stderr!.pipe(log);
    const api = new Api(label, `http://127.0.0.1:${port}`, proc);
    await waitFor(
      `${label} to answer`,
      async () => {
        if (proc.exitCode !== null)
          throw new Error(`${label} exited with ${proc.exitCode}`);
        return api
          .call('GET', '/healthz')
          .then((r) => r.status === 200)
          .catch(() => false);
      },
      30_000,
    );
    this.apis.push(api);
    this.gas ??= (await api.get('/v1/wallets')).gas;
    return api;
  }

  async stopAll(): Promise<void> {
    await Promise.all(this.apis.map((a) => a.kill('SIGTERM')));
  }

  async sql<T = Record<string, unknown>>(text: string): Promise<T[]> {
    const c = new pg.Client({ connectionString: this.dbUrl });
    await c.connect();
    try {
      return (await c.query(text)).rows as T[];
    } finally {
      await c.end();
    }
  }

  // The API instance that holds the gas wallet lease right now.
  async leaseHolder(): Promise<Api | undefined> {
    const [row] = await this.sql<{ owner: string }>(
      `SELECT owner FROM worker_leases WHERE name = 'gas-wallet' AND expires_at > now()`,
    );
    return this.apis.find((a) => a.alive && row?.owner.includes(`-${a.pid}-`));
  }

  async mined(hash: Hex): Promise<void> {
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`${hash} reverted`);
  }

  // Funds the gas wallet and books it once the transfer is deep enough.
  async fundGas(api: Api, eth: bigint): Promise<void> {
    const hash = await wallet.sendTransaction({ to: this.gas, value: eth });
    await this.mined(hash);
    await waitFor('gas funding to be booked', async () => {
      const r = await api.call('POST', '/v1/wallets/gas/fundings', {
        txHash: hash,
      });
      return r.status === 201 || r.status === 200;
    });
  }

  async balance(api: Api, accountId: number, asset = 'ETH'): Promise<bigint> {
    const { balances } = await api.get(`/v1/accounts/${accountId}/balances`);
    return BigInt(
      balances.find((b: { asset: string }) => b.asset === asset).amount,
    );
  }

  async signWith(
    api: Api,
    safeTxId: number,
    signers: typeof owners,
  ): Promise<void> {
    for (const owner of signers) {
      await api.send('POST', `/v1/safe/txs/${safeTxId}/signatures`, {
        signature: await this.signature(api, safeTxId, owner),
      });
    }
  }

  // An owner's signature over a Safe transaction, from the typed data the API serves.
  async signature(
    api: Api,
    safeTxId: number,
    owner: (typeof owners)[number],
  ): Promise<Hex> {
    const { typedData } = await api.get(`/v1/safe/txs/${safeTxId}`);
    const m = typedData.message;
    return owner.signTypedData({
      ...typedData,
      message: {
        ...m,
        value: BigInt(m.value),
        safeTxGas: BigInt(m.safeTxGas),
        baseGas: BigInt(m.baseGas),
        gasPrice: BigInt(m.gasPrice),
        nonce: BigInt(m.nonce),
      },
    });
  }

  async mismatches(api: Api): Promise<string[]> {
    const { wallets } = await api.get('/v1/reconciliation');
    return (wallets as { account: string; asset: string; diff: string }[])
      .filter((w) => w.diff !== '0')
      .map((w) => `${w.account} ${w.asset} ${w.diff}`);
  }

  async summarize(api: Api): Promise<void> {
    const count = async (sql: string) =>
      (await this.sql<{ k: string; n: number }>(sql))
        .map((r) => `${r.k} ${r.n}`)
        .join(', ') || '-';
    this.report.numbers.push(
      [
        '출금 상태',
        await count(
          `SELECT status::text AS k, count(*)::int AS n FROM withdrawals GROUP BY 1 ORDER BY 1`,
        ),
      ],
      [
        'Safe 거래',
        await count(
          `SELECT kind || ' ' || status AS k, count(*)::int AS n FROM safe_txs GROUP BY 1 ORDER BY 1`,
        ),
      ],
      [
        '스윕',
        await count(
          `SELECT status::text AS k, count(*)::int AS n FROM sweeps GROUP BY 1 ORDER BY 1`,
        ),
      ],
      [
        '입금',
        await count(
          `SELECT status::text AS k, count(*)::int AS n FROM deposits GROUP BY 1 ORDER BY 1`,
        ),
      ],
      [
        '분개',
        await count(
          `SELECT kind AS k, count(*)::int AS n FROM journals GROUP BY 1 ORDER BY 1`,
        ),
      ],
      ['Safe 논스', String((await api.get('/v1/safe')).nonce)],
      ['원장과 체인이 다른 지갑', String((await this.mismatches(api)).length)],
    );
  }

  write(meta: { title: string; about: string; setup: string }): string {
    const out = join(REPO_DIR, 'docs', 'scenarios', `${this.name}.md`);
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, this.report.markdown({ name: this.name, ...meta }));
    return out;
  }
}
