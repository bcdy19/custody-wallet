import {
  concat,
  encodeFunctionData,
  getContractAddress,
  hashTypedData,
  hexToNumber,
  keccak256,
  pad,
  sliceHex,
  toBytes,
  toHex,
  zeroAddress,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import { mnemonicToAccount } from 'viem/accounts';
import {
  SafeAbi,
  SafeBytecode,
  SafeProxyBytecode,
  SafeProxyFactoryBytecode,
} from '../contracts/Safe.js';

// Deterministic deployment proxy (EIP-2470 style CREATE2 factory). Anvil has it at genesis, so the
// Safe singleton and factory land at the same address on every fresh local chain.
export const CREATE2_DEPLOYER: Address =
  '0x4e59b44847b379578588920ca78fbf26c0b4956c';
export const CREATE2_SALT: Hex = pad('0x00', { size: 32 });

export const singletonAddress = getContractAddress({
  opcode: 'CREATE2',
  from: CREATE2_DEPLOYER,
  salt: CREATE2_SALT,
  bytecode: SafeBytecode,
});
export const factoryAddress = getContractAddress({
  opcode: 'CREATE2',
  from: CREATE2_DEPLOYER,
  salt: CREATE2_SALT,
  bytecode: SafeProxyFactoryBytecode,
});

export function setupData(owners: Address[], threshold: number): Hex {
  return encodeFunctionData({
    abi: SafeAbi,
    functionName: 'setup',
    args: [
      owners,
      BigInt(threshold),
      zeroAddress,
      '0x',
      zeroAddress,
      zeroAddress,
      0n,
      zeroAddress,
    ],
  });
}

// The address SafeProxyFactory.createProxyWithNonce deploys to (Safe 1.4.1):
// salt = keccak256(keccak256(initializer) ++ saltNonce), init code = proxy creation code ++ singleton.
export function safeAddress(
  owners: Address[],
  threshold: number,
  saltNonce: bigint,
): Address {
  const salt = keccak256(
    concat([
      keccak256(setupData(owners, threshold)),
      toHex(saltNonce, { size: 32 }),
    ]),
  );
  return getContractAddress({
    opcode: 'CREATE2',
    from: factoryAddress,
    salt,
    bytecode: concat([SafeProxyBytecode, pad(singletonAddress, { size: 32 })]),
  });
}

// On Anvil the treasury is a 2-of-3 Safe owned by accounts 1-3 of the well-known development
// mnemonic, so the console can sign with them through the node. The salt comes from the deposit
// xpub: each key set gets its own Safe.
export const DEV_MNEMONIC =
  'test test test test test test test test test test test junk';
export const DEV_OWNERS: Address[] = [1, 2, 3].map(
  (i) => mnemonicToAccount(DEV_MNEMONIC, { addressIndex: i }).address,
);
export const DEV_THRESHOLD = 2;
export const devSaltNonce = (xpub: string): bigint =>
  BigInt(keccak256(toBytes(xpub)));
export const devSafeAddress = (xpub: string): Address =>
  safeAddress(DEV_OWNERS, DEV_THRESHOLD, devSaltNonce(xpub));

// A call from the Safe. Gas refunds are not used (safeTxGas, baseGas and gasPrice are 0), so a
// failing inner call reverts execTransaction and the nonce stays unused.
export interface SafeCall {
  to: Address;
  value: bigint;
  data: Hex;
  nonce: bigint;
}

export const safeTxTypes = {
  SafeTx: [
    { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' },
    { name: 'data', type: 'bytes' },
    { name: 'operation', type: 'uint8' },
    { name: 'safeTxGas', type: 'uint256' },
    { name: 'baseGas', type: 'uint256' },
    { name: 'gasPrice', type: 'uint256' },
    { name: 'gasToken', type: 'address' },
    { name: 'refundReceiver', type: 'address' },
    { name: 'nonce', type: 'uint256' },
  ],
} as const;

export function safeTxTypedData(
  chainId: number,
  safe: Address,
  call: SafeCall,
) {
  return {
    domain: { chainId, verifyingContract: safe },
    types: safeTxTypes,
    primaryType: 'SafeTx' as const,
    message: {
      to: call.to,
      value: call.value,
      data: call.data,
      operation: 0,
      safeTxGas: 0n,
      baseGas: 0n,
      gasPrice: 0n,
      gasToken: zeroAddress,
      refundReceiver: zeroAddress,
      nonce: call.nonce,
    },
  };
}

export const safeTxHash = (
  chainId: number,
  safe: Address,
  call: SafeCall,
): Hash => hashTypedData(safeTxTypedData(chainId, safe, call));

// Safe wants ECDSA signatures as r ++ s ++ v with v 27 or 28, ordered by owner address ascending.
export function packSignatures(
  sigs: { signer: string; signature: string }[],
): Hex {
  const sorted = [...sigs].sort((a, b) =>
    BigInt(a.signer) < BigInt(b.signer) ? -1 : 1,
  );
  return concat(sorted.map((s) => normalizeSignature(s.signature as Hex)));
}

export function normalizeSignature(sig: Hex): Hex {
  if (toBytes(sig).length !== 65) throw new Error('signature must be 65 bytes');
  const v = hexToNumber(sliceHex(sig, 64, 65));
  if (v === 27 || v === 28) return sig;
  if (v === 0 || v === 1)
    return concat([sliceHex(sig, 0, 64), toHex(v + 27, { size: 1 })]);
  throw new Error(`unsupported signature v=${v}`);
}

export function execTransactionData(call: SafeCall, signatures: Hex): Hex {
  return encodeFunctionData({
    abi: SafeAbi,
    functionName: 'execTransaction',
    args: [
      call.to,
      call.value,
      call.data,
      0,
      0n,
      0n,
      0n,
      zeroAddress,
      zeroAddress,
      signatures,
    ],
  });
}
