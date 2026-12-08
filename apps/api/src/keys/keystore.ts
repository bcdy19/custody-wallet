import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from 'node:crypto';

// The master mnemonic encrypted with a password: scrypt for the key, AES-256-GCM for the data.
// The public parts (xpub, gas wallet) are kept in clear so they can be shown without the password.
export interface Keystore {
  version: 1;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
  cipher: { name: 'aes-256-gcm'; iv: string; tag: string; data: string };
  xpub: string;
  gas: string;
}

const N = 2 ** 17;
const R = 8;
const P = 1;
const maxmem = 256 * 1024 * 1024;

const key = (password: string, salt: Buffer, n: number, r: number, p: number) =>
  scryptSync(password, salt, 32, { N: n, r, p, maxmem });

export function encryptMnemonic(
  mnemonic: string,
  password: string,
  pub: { xpub: string; gas: string },
): Keystore {
  if (password.length < 12)
    throw new Error('password must be at least 12 characters');
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    'aes-256-gcm',
    key(password, salt, N, R, P),
    iv,
  );
  const data = Buffer.concat([cipher.update(mnemonic, 'utf8'), cipher.final()]);
  return {
    version: 1,
    kdf: { name: 'scrypt', N, r: R, p: P, salt: salt.toString('hex') },
    cipher: {
      name: 'aes-256-gcm',
      iv: iv.toString('hex'),
      tag: cipher.getAuthTag().toString('hex'),
      data: data.toString('hex'),
    },
    ...pub,
  };
}

export function decryptMnemonic(ks: Keystore, password: string): string {
  if (
    ks.version !== 1 ||
    ks.kdf.name !== 'scrypt' ||
    ks.cipher.name !== 'aes-256-gcm'
  )
    throw new Error('unsupported keystore');
  const { N: n, r, p, salt } = ks.kdf;
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key(password, Buffer.from(salt, 'hex'), n, r, p),
    Buffer.from(ks.cipher.iv, 'hex'),
  );
  decipher.setAuthTag(Buffer.from(ks.cipher.tag, 'hex'));
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(ks.cipher.data, 'hex')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new Error('wrong keystore password');
  }
}
