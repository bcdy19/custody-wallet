import {
  concat,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type Transport,
  type WalletClient,
} from 'viem';
import {
  SafeBytecode,
  SafeProxyFactoryAbi,
  SafeProxyFactoryBytecode,
} from '../contracts/Safe.js';
import {
  CREATE2_DEPLOYER,
  CREATE2_SALT,
  factoryAddress,
  safeAddress,
  setupData,
  singletonAddress,
} from './safe.js';

type Wallet = WalletClient<Transport, Chain, Account>;

// Deploys the Safe singleton and factory through the CREATE2 deployer if they are missing, then the
// Safe proxy itself. Safe to call again: each step is skipped when its code is already there.
export async function ensureSafe(
  wallet: Wallet,
  client: PublicClient,
  owners: Address[],
  threshold: number,
  saltNonce: bigint,
): Promise<Address> {
  const deployed = async (address: Address) =>
    ((await client.getCode({ address })) ?? '0x') !== '0x';
  const wait = async (hash: Hex) => {
    const r = await client.waitForTransactionReceipt({ hash });
    if (r.status !== 'success') throw new Error(`deployment ${hash} reverted`);
  };

  for (const [address, code] of [
    [singletonAddress, SafeBytecode],
    [factoryAddress, SafeProxyFactoryBytecode],
  ] as const) {
    if (await deployed(address)) continue;
    await wait(
      await wallet.sendTransaction({
        to: CREATE2_DEPLOYER,
        data: concat([CREATE2_SALT, code]),
      }),
    );
  }

  const safe = safeAddress(owners, threshold, saltNonce);
  if (!(await deployed(safe))) {
    await wait(
      await wallet.writeContract({
        address: factoryAddress,
        abi: SafeProxyFactoryAbi,
        functionName: 'createProxyWithNonce',
        args: [singletonAddress, setupData(owners, threshold), saltNonce],
      }),
    );
  }
  return safe;
}
