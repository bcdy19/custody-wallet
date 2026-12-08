import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Address } from 'viem';
import { ChainService } from '../chain/chain.service.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../db/prisma.service.js';
import { addressFromXpub, depositXpub, devMaster } from './hd.js';

export const ANVIL_CHAIN_ID = 31337;

@Injectable()
export class KeysService implements OnModuleInit {
  private readonly log = new Logger(KeysService.name);
  xpub = '';
  private ready?: Promise<void>;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly chain: ChainService,
    private readonly db: PrismaService,
  ) {}

  // Binds the database to one xpub. Starting with another would hand out addresses nobody holds the
  // keys for, and the existing ones would no longer match their indexes.
  onModuleInit(): Promise<void> {
    return this.init();
  }

  init(): Promise<void> {
    this.ready ??= this.bind();
    return this.ready;
  }

  private async bind(): Promise<void> {
    const chainId = await this.chain.client.getChainId();
    const configured = this.config.get('DEPOSIT_XPUB', { infer: true });
    if (!configured && chainId !== ANVIL_CHAIN_ID) {
      throw new Error(`DEPOSIT_XPUB is required on chain ${chainId}`);
    }
    const xpub = configured ?? depositXpub(devMaster());
    await this.db.hdRoot.createMany({
      data: [{ id: 1, xpub }],
      skipDuplicates: true,
    });
    const bound = await this.db.hdRoot.findUniqueOrThrow({ where: { id: 1 } });
    if (bound.xpub !== xpub) {
      throw new Error(
        'database was set up with a different DEPOSIT_XPUB; its deposit addresses come from that key',
      );
    }
    this.xpub = xpub;
    this.log.log(`deposit xpub ${xpub.slice(0, 12)}…${xpub.slice(-6)}`);
  }

  depositAddress(index: number): Address {
    return addressFromXpub(this.xpub, index);
  }
}
