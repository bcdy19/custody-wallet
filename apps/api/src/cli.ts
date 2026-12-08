// Development commands against the local Anvil chain, run with `node dist/cli.js <command>`.
// They send from an Anvil-funded development account and talk to the API for bookkeeping.
import {
  createPublicClient,
  createWalletClient,
  http,
  parseEther,
  parseUnits,
  type Address,
  type Hash,
} from 'viem';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import {
  english,
  generateMnemonic,
  mnemonicToAccount,
  privateKeyToAccount,
} from 'viem/accounts';
import { foundry } from 'viem/chains';
import { TestUSDAbi, TestUSDBytecode } from './contracts/TestUSD.js';
import {
  addressFromXpub,
  depositXpub,
  devMaster,
  GAS_PATH,
  masterFromMnemonic,
  privateKeyAt,
} from './keys/hd.js';
import { encryptMnemonic } from './keys/keystore.js';
import { ensureSafe } from './safe/deploy.js';
import {
  DEV_OWNERS,
  DEV_THRESHOLD,
  devSafeAddress,
  devSaltNonce,
} from './safe/safe.js';

const rpc = process.env.RPC_URL ?? 'http://127.0.0.1:8547';
const api = process.env.API_URL ?? 'http://127.0.0.1:3100';
const chain = { ...foundry, id: 31337 };
const account = mnemonicToAccount(
  'test test test test test test test test test test test junk',
  {
    addressIndex: 7,
  },
);
const client = createPublicClient({ chain, transport: http(rpc) });
const wallet = createWalletClient({ chain, transport: http(rpc), account });

async function call(
  path: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
): Promise<any> {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok)
    throw new Error(`${path}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function mined(hash: Hash, depth = 1n): Promise<void> {
  const r = await client.waitForTransactionReceipt({ hash });
  while (
    (await client.getBlockNumber({ cacheTime: 0 })) - r.blockNumber + 1n <
    depth
  ) {
    await new Promise((res) => setTimeout(res, 500));
  }
}

const commands: Record<string, (args: string[]) => Promise<void>> = {
  // keys-new [file]: a new master mnemonic, encrypted with KEYSTORE_PASSWORD. Prints only public data.
  async 'keys-new'([
    file = `${homedir()}/.custody-wallet/sepolia-master.json`,
  ]) {
    const password = process.env.KEYSTORE_PASSWORD;
    if (!password) throw new Error('set KEYSTORE_PASSWORD in this shell first');
    if (existsSync(file)) throw new Error(`${file} exists; not overwriting it`);
    const mnemonic = generateMnemonic(english, 256);
    const master = masterFromMnemonic(mnemonic);
    const xpub = depositXpub(master);
    const gas = privateKeyToAccount(privateKeyAt(master, GAS_PATH)).address;
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(
      file,
      JSON.stringify(
        encryptMnemonic(mnemonic, password, { xpub, gas }),
        null,
        2,
      ),
      {
        mode: 0o600,
      },
    );
    console.log(`keystore     ${file}`);
    console.log(`deposit xpub ${xpub}`);
    console.log(`gas wallet   ${gas}`);
    console.log(`first deposit address ${addressFromXpub(xpub, 0)}`);
  },
  // dev-safe: deploys the treasury Safe the API expects on Anvil (2-of-3, development accounts 1-3)
  async 'dev-safe'() {
    const xpub = process.env.DEPOSIT_XPUB ?? depositXpub(devMaster());
    const { treasury } = await call('/v1/wallets');
    if (treasury?.toLowerCase() !== devSafeAddress(xpub).toLowerCase())
      throw new Error(
        `the API's treasury ${treasury} is not the development Safe for this key`,
      );
    const safe = await ensureSafe(
      wallet,
      client,
      DEV_OWNERS,
      DEV_THRESHOLD,
      devSaltNonce(xpub),
    );
    console.log(`treasury Safe ${safe}, owners ${DEV_OWNERS.join(', ')}`);
  },
  // price <symbol> <won per whole unit>
  async price([symbol, krw]) {
    const { assets } = await call('/v1/assets');
    const asset = assets.find((a: { symbol: string }) => a.symbol === symbol);
    if (!asset) throw new Error(`no asset ${symbol}`);
    await call(`/v1/assets/${asset.id}/price`, { krw }, 'PUT');
    console.log(`${symbol}: ${krw} KRW`);
  },
  // sanctions <sdn.csv>: loads the EVM addresses from the OFAC SDN list
  async sanctions([file]) {
    const { added } = await call('/v1/sanctions', {
      source: 'OFAC SDN',
      sdnCsv: readFileSync(file, 'utf8'),
    });
    console.log(`${added} new addresses`);
  },
  // deploy-token [sweepMin in whole tokens]
  async 'deploy-token'([min = '1']) {
    const hash = await wallet.deployContract({
      abi: TestUSDAbi,
      bytecode: TestUSDBytecode,
    });
    const { contractAddress } = await client.waitForTransactionReceipt({
      hash,
    });
    const asset = await call('/v1/assets', {
      contract: contractAddress,
      sweepMin: parseUnits(min, 6).toString(),
    });
    console.log(`TUSD ${contractAddress} registered as asset ${asset.id}`);
  },
  // send-eth <to> <eth>
  async 'send-eth'([to, eth]) {
    const hash = await wallet.sendTransaction({
      to: to as Address,
      value: parseEther(eth),
    });
    await mined(hash);
    console.log(`${eth} ETH to ${to}: ${hash}`);
  },
  // mint <to> <amount in whole tokens>
  async mint([to, amount]) {
    const { assets } = await call('/v1/assets');
    const token = assets.find(
      (a: { contract: string | null }) => a.contract,
    )?.contract;
    if (!token) throw new Error('no token registered; run deploy-token first');
    const hash = await wallet.writeContract({
      address: token,
      abi: TestUSDAbi,
      functionName: 'mint',
      args: [to as Address, parseUnits(amount, 6)],
    });
    await mined(hash);
    console.log(`${amount} TUSD to ${to}: ${hash}`);
  },
  // fund-gas <eth>: sends ETH to the gas wallet and books it once it is deep enough
  async 'fund-gas'([eth = '1']) {
    const { gas } = await call('/v1/wallets');
    if (!gas) throw new Error('the API has no gas wallet');
    const hash = await wallet.sendTransaction({
      to: gas,
      value: parseEther(eth),
    });
    await mined(hash, BigInt(process.env.CONFIRMATIONS ?? '3'));
    await call('/v1/wallets/gas/fundings', { txHash: hash });
    console.log(`${eth} ETH to gas wallet ${gas}: ${hash}`);
  },
};

const [name, ...args] = process.argv.slice(2);
const command = commands[name];
if (!command) {
  console.error(`commands: ${Object.keys(commands).join(', ')}`);
  process.exit(1);
}
await command(args);
