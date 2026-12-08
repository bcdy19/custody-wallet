import { secp256k1 } from '@noble/curves/secp256k1';
import { HDKey } from '@scure/bip32';
import { mnemonicToSeedSync } from '@scure/bip39';
import { bytesToHex, keccak256, toBytes, type Address, type Hex } from 'viem';
import { privateKeyToAddress, publicKeyToAddress } from 'viem/accounts';

// Deposit addresses are the children of m/44'/60'/0'/0, the external chain of the first Ethereum
// account in BIP-44. The xpub at this path is enough to derive every address; spending needs the
// private key at the same path.
export const DEPOSIT_PATH = "m/44'/60'/0'/0";
// The gas wallet pays for token sweep top-ups and for executing treasury Safe transactions.
export const GAS_PATH = "m/44'/60'/1'/0/0";

export function masterFromMnemonic(mnemonic: string): HDKey {
  return HDKey.fromMasterSeed(mnemonicToSeedSync(mnemonic));
}

// A fixed master key for the local Anvil chain only. Anyone can compute it from this source.
export function devMaster(): HDKey {
  return HDKey.fromMasterSeed(
    toBytes(keccak256(toBytes('custody-wallet/dev'))),
  );
}

export function depositXpub(master: HDKey): string {
  return master.derive(DEPOSIT_PATH).publicExtendedKey;
}

export function addressFromXpub(xpub: string, index: number): Address {
  const child = HDKey.fromExtendedKey(xpub).deriveChild(index);
  if (!child.publicKey) throw new Error(`no public key at index ${index}`);
  // BIP-32 keys are compressed; an Ethereum address hashes the uncompressed point.
  const point = secp256k1.ProjectivePoint.fromHex(child.publicKey);
  return publicKeyToAddress(bytesToHex(point.toRawBytes(false)));
}

export function depositPrivateKey(master: HDKey, index: number): Hex {
  const child = master.derive(DEPOSIT_PATH).deriveChild(index);
  if (!child.privateKey) throw new Error(`no private key at index ${index}`);
  return bytesToHex(child.privateKey);
}

export function addressFromPrivateKey(key: Hex): Address {
  return privateKeyToAddress(key);
}

export function privateKeyAt(master: HDKey, path: string): Hex {
  const key = master.derive(path).privateKey;
  if (!key) throw new Error(`no private key at ${path}`);
  return bytesToHex(key);
}
