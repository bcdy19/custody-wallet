import { Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../db/prisma.service.js';
import { KeysService } from '../keys/keys.service.js';
import { customerAccount, LedgerService } from '../ledger/ledger.service.js';

export interface BalanceView {
  asset: string;
  decimals: number;
  amount: string;
}

export interface AccountView {
  id: number;
  externalId: string;
  depositAddress: string;
  hdIndex: number;
  createdAt: string;
}

const withAddress = { depositAddress: true } as const;
type AccountRow = Prisma.AccountGetPayload<{ include: typeof withAddress }>;

function view(a: AccountRow): AccountView {
  if (!a.depositAddress)
    throw new Error(`account ${a.id} has no deposit address`);
  return {
    id: a.id,
    externalId: a.externalId,
    depositAddress: a.depositAddress.address,
    hdIndex: a.depositAddress.hdIndex,
    createdAt: a.createdAt.toISOString(),
  };
}

@Injectable()
export class AccountsService {
  constructor(
    private readonly db: PrismaService,
    private readonly keys: KeysService,
    private readonly ledger: LedgerService,
  ) {}

  // What the service owes the customer per asset: the customer ledger account, sign flipped.
  async balances(id: number): Promise<BalanceView[]> {
    await this.get(id);
    const [sums, assets] = await Promise.all([
      this.ledger.balances(customerAccount(id)),
      this.db.asset.findMany({ orderBy: { id: 'asc' } }),
    ]);
    return assets.map((a) => ({
      asset: a.symbol,
      decimals: a.decimals,
      amount: (-(sums.get(a.id) ?? 0n)).toString(),
    }));
  }

  // Creates the account and its deposit address, or returns the existing one for the same externalId.
  // The index counter moves in the same transaction as the insert, so a failed insert hands the index
  // back and indexes stay gapless.
  async create(
    externalId: string,
  ): Promise<{ account: AccountView; created: boolean }> {
    const existing = await this.find(externalId);
    if (existing) return { account: existing, created: false };
    try {
      const account = await this.db.$transaction(async (tx) => {
        const [{ index }] = await tx.$queryRaw<{ index: number }[]>`
          UPDATE hd_root SET next_index = next_index + 1 WHERE id = 1 RETURNING next_index - 1 AS index`;
        return tx.account.create({
          data: {
            externalId,
            depositAddress: {
              create: {
                hdIndex: index,
                address: this.keys.depositAddress(index).toLowerCase(),
              },
            },
          },
          include: withAddress,
        });
      });
      return { account: view(account), created: true };
    } catch (err) {
      // Another request created the same externalId first; its transaction kept the index.
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.find(externalId);
        if (raced) return { account: raced, created: false };
      }
      throw err;
    }
  }

  async get(id: number): Promise<AccountView> {
    const a = await this.db.account.findUnique({
      where: { id },
      include: withAddress,
    });
    if (!a) throw new NotFoundException(`account ${id} not found`);
    return view(a);
  }

  async list(): Promise<AccountView[]> {
    const rows = await this.db.account.findMany({
      include: withAddress,
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(view);
  }

  private async find(externalId: string): Promise<AccountView | null> {
    const a = await this.db.account.findUnique({
      where: { externalId },
      include: withAddress,
    });
    return a ? view(a) : null;
  }
}
