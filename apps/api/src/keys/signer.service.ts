import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { HDKey } from '@scure/bip32';
import { getAddress, keccak256, type Address, type Hash, type Hex } from 'viem';
import { privateKeyToAccount, type PrivateKeyAccount } from 'viem/accounts';
import { ChainService } from '../chain/chain.service.js';
import type { Env } from '../config/env.js';
import { readFileSync } from 'node:fs';
import { devSafeAddress } from '../safe/safe.js';
import { decryptMnemonic, type Keystore } from './keystore.js';
import {
  depositPrivateKey,
  depositXpub,
  devMaster,
  GAS_PATH,
  masterFromMnemonic,
  privateKeyAt,
} from './hd.js';
import { ANVIL_CHAIN_ID, KeysService } from './keys.service.js';

export interface TxFields {
  to: Address;
  value?: bigint;
  data?: Hex;
  nonce: number;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

// Holds the master key for the sweeper and the Safe executor. Checks that it is the key behind the
// database's xpub, so it can actually spend from the addresses that were handed out.
@Injectable()
export class SignerService implements OnModuleInit {
  private readonly log = new Logger(SignerService.name);
  private master?: HDKey;
  private gasQueue: Promise<unknown> = Promise.resolve();
  gas?: PrivateKeyAccount;
  // The treasury Safe that sweeps fill and withdrawals are paid from.
  treasury?: Address;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly chain: ChainService,
    private readonly keys: KeysService,
  ) {}

  get available(): boolean {
    return this.master !== undefined && this.treasury !== undefined;
  }

  async onModuleInit(): Promise<void> {
    await this.keys.init();
    const chainId = await this.chain.client.getChainId();
    const treasury = this.config.get('TREASURY_ADDRESS', { infer: true });
    this.treasury = treasury
      ? getAddress(treasury)
      : chainId === ANVIL_CHAIN_ID
        ? devSafeAddress(this.keys.xpub)
        : undefined;
    if (!this.treasury)
      this.log.warn(
        'TREASURY_ADDRESS not set: sweeping and withdrawals are off',
      );
    const mnemonic = this.mnemonic();
    const master = mnemonic
      ? masterFromMnemonic(mnemonic)
      : chainId === ANVIL_CHAIN_ID
        ? devMaster()
        : undefined;
    if (!master) {
      this.log.warn('MASTER_MNEMONIC not set: sweeping is off');
      return;
    }
    if (depositXpub(master) !== this.keys.xpub) {
      if (mnemonic)
        throw new Error(
          'the master key (MASTER_MNEMONIC or MASTER_KEYSTORE) is not the key behind DEPOSIT_XPUB',
        );
      // DEPOSIT_XPUB came from elsewhere; the dev key cannot spend from those addresses.
      this.log.warn(
        'DEPOSIT_XPUB is not the dev key and MASTER_MNEMONIC is not set: sweeping is off',
      );
      return;
    }
    this.master = master;
    this.gas = privateKeyToAccount(privateKeyAt(master, GAS_PATH));
  }

  private mnemonic(): string | undefined {
    const plain = this.config.get('MASTER_MNEMONIC', { infer: true });
    const file = this.config.get('MASTER_KEYSTORE', { infer: true });
    if (plain && file)
      throw new Error('set MASTER_MNEMONIC or MASTER_KEYSTORE, not both');
    if (!file) return plain;
    const password = this.config.get('KEYSTORE_PASSWORD', { infer: true });
    if (!password) throw new Error('MASTER_KEYSTORE needs KEYSTORE_PASSWORD');
    return decryptMnemonic(
      JSON.parse(readFileSync(file, 'utf8')) as Keystore,
      password,
    );
  }

  // Runs fn after every earlier call has finished. The sweeper and the Safe executor both send from the
  // gas wallet and read its pending nonce; running them one at a time keeps them off each other's nonce.
  withGasWallet<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.gasQueue.then(fn, fn);
    this.gasQueue = run.catch(() => undefined);
    return run;
  }

  depositAccount(index: number): PrivateKeyAccount {
    if (!this.master) throw new Error('no master key');
    return privateKeyToAccount(depositPrivateKey(this.master, index));
  }

  async sign(
    account: PrivateKeyAccount,
    tx: TxFields,
  ): Promise<{ raw: Hex; hash: Hash }> {
    const raw = await account.signTransaction({
      type: 'eip1559',
      chainId: this.chain.chainId,
      ...tx,
    });
    return { raw, hash: keccak256(raw) };
  }
}
