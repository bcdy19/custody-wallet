import { Injectable } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service.js';
import type { DepositStatus } from '../generated/prisma/client.js';

export interface DepositView {
  id: number;
  accountId: number;
  address: string;
  asset: string;
  amount: string;
  decimals: number;
  status: DepositStatus;
  txHash: string;
  logIndex: number;
  blockNumber: string;
  fromAddress: string;
  createdAt: string;
}

@Injectable()
export class DepositsService {
  constructor(private readonly db: PrismaService) {}

  async list(filter: {
    accountId?: number;
    status?: DepositStatus;
  }): Promise<DepositView[]> {
    const rows = await this.db.deposit.findMany({
      where: {
        status: filter.status,
        depositAddress: filter.accountId
          ? { accountId: filter.accountId }
          : undefined,
      },
      include: { asset: true, depositAddress: true },
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map((d) => ({
      id: d.id,
      accountId: d.depositAddress.accountId,
      address: d.depositAddress.address,
      asset: d.asset.symbol,
      amount: d.amount.toFixed(0),
      decimals: d.asset.decimals,
      status: d.status,
      txHash: d.txHash,
      logIndex: d.logIndex,
      blockNumber: d.blockNumber.toString(),
      fromAddress: d.fromAddress,
      createdAt: d.createdAt.toISOString(),
    }));
  }
}
