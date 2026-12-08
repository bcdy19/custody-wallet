import { Controller, Get } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service.js';

@Controller('v1/sweeps')
export class SweepsController {
  constructor(private readonly db: PrismaService) {}

  @Get()
  async list() {
    const rows = await this.db.sweep.findMany({
      include: { depositAddress: true, asset: true },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return {
      sweeps: rows.map((s) => ({
        id: s.id,
        address: s.depositAddress.address,
        accountId: s.depositAddress.accountId,
        asset: s.asset.symbol,
        decimals: s.asset.decimals,
        amount: s.amount.toFixed(0),
        status: s.status,
        topupTx: s.topupTx,
        sweepTx: s.sweepTx,
        error: s.error,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      })),
    };
  }
}
