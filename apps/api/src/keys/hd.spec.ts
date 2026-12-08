import { HDKey } from '@scure/bip32';
import {
  addressFromPrivateKey,
  addressFromXpub,
  depositPrivateKey,
  depositXpub,
  devMaster,
  masterFromMnemonic,
} from './hd.js';

describe('HD deposit addresses', () => {
  // The well-known development mnemonic; its first account is the first account Anvil and Hardhat fund.
  const mnemonic =
    'test test test test test test test test test test test junk';

  it('derives the standard first Ethereum account from the xpub alone', () => {
    const xpub = depositXpub(masterFromMnemonic(mnemonic));
    expect(addressFromXpub(xpub, 0)).toBe(
      '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
    );
    expect(addressFromXpub(xpub, 1)).toBe(
      '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
    );
  });

  it('gives the same address from the xpub as from the private key', () => {
    const master = devMaster();
    const xpub = depositXpub(master);
    for (const i of [0, 1, 2, 17, 1000]) {
      expect(addressFromXpub(xpub, i)).toBe(
        addressFromPrivateKey(depositPrivateKey(master, i)),
      );
    }
  });

  it('holds no private key in the xpub or its children', () => {
    const root = HDKey.fromExtendedKey(depositXpub(devMaster()));
    expect(root.privateKey).toBeNull();
    expect(root.deriveChild(5).privateKey).toBeNull();
  });
});
