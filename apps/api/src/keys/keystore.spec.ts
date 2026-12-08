import { decryptMnemonic, encryptMnemonic } from './keystore.js';

const mnemonic = 'test test test test test test test test test test test junk';
const pub = {
  xpub: 'xpub-example',
  gas: '0x0000000000000000000000000000000000000001',
};

describe('keystore', () => {
  it('decrypts with the right password only', () => {
    const ks = encryptMnemonic(mnemonic, 'correct horse battery', pub);
    expect(JSON.stringify(ks)).not.toContain('junk');
    expect(decryptMnemonic(ks, 'correct horse battery')).toBe(mnemonic);
    expect(() => decryptMnemonic(ks, 'correct horse battary')).toThrow(
      'wrong keystore password',
    );
  });

  it('refuses a short password', () => {
    expect(() => encryptMnemonic(mnemonic, 'short', pub)).toThrow(
      /12 characters/,
    );
  });
});
