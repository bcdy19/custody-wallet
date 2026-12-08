import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  type Address,
  type Hash,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { TestUSDAbi, TestUSDBytecode } from '../src/contracts/TestUSD.js';

const rpc = http(process.env.RPC_URL ?? 'http://127.0.0.1:8547');
const chain = { ...foundry, id: 31337 };

export const publicClient = createPublicClient({ chain, transport: rpc });
export const testClient = createTestClient({
  chain,
  mode: 'anvil',
  transport: rpc,
});

// Accounts Anvil funds from the well-known development mnemonic. Deposit addresses come from a
// different key, so these are outside senders.
const devMnemonic =
  'test test test test test test test test test test test junk';
export const sender = mnemonicToAccount(devMnemonic, { addressIndex: 5 });
export const wallet = createWalletClient({
  chain,
  transport: rpc,
  account: sender,
});

export async function mine(blocks = 1): Promise<void> {
  await testClient.mine({ blocks });
}

export async function deployToken(): Promise<Address> {
  const hash = await wallet.deployContract({
    abi: TestUSDAbi,
    bytecode: TestUSDBytecode,
  });
  await mine();
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (!receipt.contractAddress) throw new Error('token not deployed');
  return receipt.contractAddress;
}

export async function sendEth(to: string, value: bigint): Promise<Hash> {
  return wallet.sendTransaction({ to: to as Address, value });
}

export async function mint(
  token: Address,
  to: string,
  value: bigint,
): Promise<Hash> {
  return wallet.writeContract({
    address: token,
    abi: TestUSDAbi,
    functionName: 'mint',
    args: [to as Address, value],
  });
}

export async function tokenBalance(
  token: Address,
  of: string,
): Promise<bigint> {
  return publicClient.readContract({
    address: token,
    abi: TestUSDAbi,
    functionName: 'balanceOf',
    args: [of as Address],
  });
}

export async function waitMined(hash: Hash): Promise<void> {
  await publicClient.waitForTransactionReceipt({ hash });
}

export async function pauseIntervalMining<T>(fn: () => Promise<T>): Promise<T> {
  await testClient.setIntervalMining({ interval: 0 });
  try {
    return await fn();
  } finally {
    await testClient.setIntervalMining({ interval: 2 });
  }
}
