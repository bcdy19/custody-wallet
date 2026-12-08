import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ChainService } from '../chain/chain.service.js';
import { PrismaService } from '../db/prisma.service.js';

export interface Health {
  chainId: number;
  block: string;
  db: 'ok';
}

@Controller()
export class HealthController {
  constructor(
    private readonly chain: ChainService,
    private readonly db: PrismaService,
  ) {}

  @Get('healthz')
  async health(): Promise<Health> {
    try {
      const [block] = await Promise.all([
        this.chain.client.getBlockNumber({ cacheTime: 0 }),
        this.db.$queryRaw`SELECT 1`,
      ]);
      return { chainId: this.chain.chainId, block: block.toString(), db: 'ok' };
    } catch (err) {
      throw new ServiceUnavailableException((err as Error).message);
    }
  }
}
