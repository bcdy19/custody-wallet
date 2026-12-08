import { Body, Controller, Get, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { Hash } from 'viem';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe.js';
import { WalletsService, type ReconRow } from './wallets.service.js';

const fundingSchema = z.object({
  txHash: z.string().regex(/^0x[0-9a-fA-F]{64}$/, 'a transaction hash'),
});

@Controller('v1')
export class WalletsController {
  constructor(private readonly wallets: WalletsService) {}

  @Get('wallets')
  info() {
    return this.wallets.info();
  }

  @Post('wallets/gas/fundings')
  async fund(
    @Body(new ZodPipe(fundingSchema)) body: z.infer<typeof fundingSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ amount: string }> {
    const { amount, created } = await this.wallets.recordGasFunding(
      body.txHash as Hash,
    );
    res.status(created ? 201 : 200);
    return { amount };
  }

  @Get('reconciliation')
  async reconcile(): Promise<{ wallets: ReconRow[] }> {
    return { wallets: await this.wallets.reconcile() };
  }
}
