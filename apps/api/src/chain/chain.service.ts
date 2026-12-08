import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createPublicClient, http, type PublicClient } from 'viem';
import { PrismaService } from '../db/prisma.service.js';
import type { Env } from '../config/env.js';

@Injectable()
export class ChainService implements OnModuleInit {
  private readonly log = new Logger(ChainService.name);
  readonly client: PublicClient;
  chainId = 0;

  constructor(
    config: ConfigService<Env, true>,
    private readonly db: PrismaService,
  ) {
    this.client = createPublicClient({
      transport: http(config.get('RPC_URL', { infer: true })),
    });
  }

  // EIP-1559 fees whose maxFee covers the base fee doubling before inclusion.
  async fees(): Promise<{
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
  }> {
    const [block, tip] = await Promise.all([
      this.client.getBlock({ blockTag: 'latest' }),
      this.client.estimateMaxPriorityFeePerGas(),
    ]);
    const base = block.baseFeePerGas ?? 0n;
    return { maxFeePerGas: base * 2n + tip, maxPriorityFeePerGas: tip };
  }

  // Binds the database to the chain on first start and refuses a different chain afterwards.
  async onModuleInit(): Promise<void> {
    this.chainId = await this.client.getChainId();
    const id = BigInt(this.chainId);
    await this.db.network.createMany({
      data: [{ id: 1, chainId: id }],
      skipDuplicates: true,
    });
    const bound = await this.db.network.findUniqueOrThrow({ where: { id: 1 } });
    if (bound.chainId !== id) {
      throw new Error(
        `database belongs to chain ${bound.chainId}, but the RPC is chain ${id}`,
      );
    }
    this.log.log(`chain ${this.chainId}`);
  }
}
