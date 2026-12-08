import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../db/prisma.service.js';
import { big, dec } from '../common/amount.js';

export const customerAccount = (accountId: number) => `customer:${accountId}`;
export const walletAccount = (address: string) =>
  `wallet:${address.toLowerCase()}`;
// Amounts held for withdrawals that are accepted but not yet paid out.
export const PENDING_WITHDRAWALS = 'withdrawals:pending';

export interface Entry {
  account: string;
  assetId: number;
  amount: bigint;
}

@Injectable()
export class LedgerService {
  constructor(private readonly db: PrismaService) {}

  // Posts a journal inside the caller's transaction. The database rejects it at commit if it does not
  // balance per asset, and (kind, ref) rejects a second posting of the same event.
  async post(
    tx: Prisma.TransactionClient,
    kind: string,
    ref: string,
    entries: Entry[],
  ): Promise<number> {
    const journal = await tx.journal.create({
      data: {
        kind,
        ref,
        entries: {
          create: entries.map((e) => ({
            account: e.account,
            assetId: e.assetId,
            amount: dec(e.amount),
          })),
        },
      },
    });
    return journal.id;
  }

  // Sum of entries per asset for one ledger account.
  async balances(account: string): Promise<Map<number, bigint>> {
    const rows = await this.db.ledgerEntry.groupBy({
      by: ['assetId'],
      where: { account },
      _sum: { amount: true },
    });
    return new Map(
      rows.map((r) => [r.assetId, r._sum.amount ? big(r._sum.amount) : 0n]),
    );
  }
}
