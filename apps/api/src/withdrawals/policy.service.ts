import { Injectable } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service.js';
import type { Policy } from '../generated/prisma/client.js';

export interface PolicyView {
  perTxLimitKrw: string;
  dailyLimitKrw: string;
  travelRuleKrw: string;
  cooldownSec: number;
  structuringWindowSec: number;
  structuringCount: number;
  version: number;
  updatedAt: string;
}

export type PolicyUpdate = Partial<{
  perTxLimitKrw: bigint;
  dailyLimitKrw: bigint;
  travelRuleKrw: bigint;
  cooldownSec: number;
  structuringWindowSec: number;
  structuringCount: number;
}>;

const view = (p: Policy): PolicyView => ({
  perTxLimitKrw: p.perTxLimitKrw.toString(),
  dailyLimitKrw: p.dailyLimitKrw.toString(),
  travelRuleKrw: p.travelRuleKrw.toString(),
  cooldownSec: p.cooldownSec,
  structuringWindowSec: p.structuringWindowSec,
  structuringCount: p.structuringCount,
  version: p.version,
  updatedAt: p.updatedAt.toISOString(),
});

@Injectable()
export class PolicyService {
  constructor(private readonly db: PrismaService) {}

  async get(): Promise<PolicyView> {
    return view(await this.db.policy.findUniqueOrThrow({ where: { id: 1 } }));
  }

  async update(change: PolicyUpdate): Promise<PolicyView> {
    return view(
      await this.db.policy.update({
        where: { id: 1 },
        data: { ...change, version: { increment: 1 }, updatedAt: new Date() },
      }),
    );
  }
}
