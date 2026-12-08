import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { big, dec } from '../common/amount.js';
import { PrismaService } from '../db/prisma.service.js';
import {
  Prisma,
  type Asset,
  type Withdrawal,
  type WithdrawalStatus,
} from '../generated/prisma/client.js';
import { SignerService } from '../keys/signer.service.js';
import {
  customerAccount,
  LedgerService,
  PENDING_WITHDRAWALS,
  type Entry,
} from '../ledger/ledger.service.js';
import {
  SafeService,
  safeTxView,
  type SafeTxView,
} from '../safe/safe.service.js';
import { decide, evaluate, krwValue, type Check } from './policy.js';

// Withdrawals that count against limits: held or paid out.
export const LIVE: WithdrawalStatus[] = [
  'review',
  'queued',
  'cancelling',
  'done',
];

export interface WithdrawalRequest {
  accountId: number;
  requestId: string;
  assetId: number;
  to: string;
  amount: bigint;
}

export interface WithdrawalView {
  id: number;
  accountId: number;
  requestId: string;
  asset: string;
  decimals: number;
  to: string;
  amount: string;
  krwValue: string | null;
  status: WithdrawalStatus;
  checks: Check[];
  travelRule: unknown;
  policyVersion: number;
  reason: string | null;
  safeTx: SafeTxView | null;
  createdAt: string;
  updatedAt: string;
}

const include = {
  asset: true,
  safeTxs: { include: { signatures: true }, orderBy: { id: 'desc' } },
} as const;
type Row = Prisma.WithdrawalGetPayload<{ include: typeof include }>;

function view(w: Row): WithdrawalView {
  // The transaction to show: the live one, or the last one.
  const live = w.safeTxs.find((t) => t.status !== 'replaced') ?? w.safeTxs[0];
  return {
    id: w.id,
    accountId: w.accountId,
    requestId: w.requestId,
    asset: w.asset.symbol,
    decimals: w.asset.decimals,
    to: w.toAddress,
    amount: w.amount.toFixed(0),
    krwValue: w.krwValue?.toString() ?? null,
    status: w.status,
    checks: w.checks as unknown as Check[],
    travelRule: w.travelRule,
    policyVersion: w.policyVersion,
    reason: w.reason,
    safeTx: live ? safeTxView(live) : null,
    createdAt: w.createdAt.toISOString(),
    updatedAt: w.updatedAt.toISOString(),
  };
}

export const holdEntries = (w: Withdrawal): Entry[] => [
  {
    account: customerAccount(w.accountId),
    assetId: w.assetId,
    amount: big(w.amount),
  },
  { account: PENDING_WITHDRAWALS, assetId: w.assetId, amount: -big(w.amount) },
];
export const releaseEntries = (w: Withdrawal): Entry[] =>
  holdEntries(w).map((e) => ({ ...e, amount: -e.amount }));

@Injectable()
export class WithdrawalsService {
  constructor(
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly signer: SignerService,
    private readonly safe: SafeService,
  ) {}

  // Checks the request against the policy and stores the result. A request that passes is held and
  // put in the treasury Safe's queue; a flagged one is held for review; a failing one holds nothing.
  // The account row is locked for the duration, so concurrent requests see each other's holds and
  // daily totals.
  async request(
    req: WithdrawalRequest,
  ): Promise<{ withdrawal: WithdrawalView; created: boolean }> {
    const existing = await this.find(req.accountId, req.requestId);
    if (existing)
      return { withdrawal: this.same(existing, req), created: false };

    const asset = await this.db.asset.findUnique({
      where: { id: req.assetId },
    });
    if (!asset) throw new BadRequestException(`asset ${req.assetId} not found`);
    const account = await this.db.account.findUnique({
      where: { id: req.accountId },
    });
    if (!account)
      throw new NotFoundException(`account ${req.accountId} not found`);
    await this.safe.requireDeployed();
    const at = await this.safe.point();
    const to = req.to.toLowerCase();

    try {
      const id = await this.db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM accounts WHERE id = ${req.accountId} FOR UPDATE`;
        const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now()`;
        const policy = await tx.policy.findUniqueOrThrow({ where: { id: 1 } });
        const [{ sum }] = await tx.$queryRaw<{ sum: string }[]>`
          SELECT coalesce(sum(amount), 0)::text AS sum FROM ledger_entries
          WHERE account = ${customerAccount(req.accountId)} AND asset_id = ${asset.id}`;
        const entry = await tx.withdrawalAddress.findFirst({
          where: { accountId: req.accountId, address: to, removedAt: null },
        });
        const sanctioned =
          (await tx.sanctionedAddress.count({ where: { address: to } })) > 0;
        const internal = await this.isInternal(tx, to);
        const value = asset.krwPrice
          ? krwValue(req.amount, asset.decimals, asset.krwPrice)
          : null;
        const day = await tx.withdrawal.aggregate({
          where: {
            accountId: req.accountId,
            status: { in: LIVE },
            createdAt: { gt: new Date(now.getTime() - 86_400_000) },
          },
          _sum: { krwValue: true },
        });
        const under = await tx.withdrawal.findMany({
          where: {
            accountId: req.accountId,
            status: { in: LIVE },
            krwValue: { lt: policy.travelRuleKrw },
            createdAt: {
              gt: new Date(now.getTime() - policy.structuringWindowSec * 1000),
            },
          },
          select: { krwValue: true },
        });

        const checks = evaluate({
          policy,
          now,
          asset,
          amount: req.amount,
          available: -BigInt(sum),
          krwValue: value,
          internal,
          entry,
          sanctioned,
          usedTodayKrw: day._sum.krwValue ?? 0n,
          recentUnderThresholdKrw: under.map((u) => u.krwValue ?? 0n),
        });
        const status = decide(checks);
        const travelRule =
          value !== null && value >= policy.travelRuleKrw && entry
            ? {
                thresholdKrw: policy.travelRuleKrw.toString(),
                originator: account.externalId,
                beneficiaryName: entry.beneficiaryName,
                walletType: entry.walletType,
                vaspName: entry.vaspName,
              }
            : Prisma.DbNull;

        const w = await tx.withdrawal.create({
          data: {
            accountId: req.accountId,
            requestId: req.requestId,
            assetId: asset.id,
            toAddress: to,
            amount: dec(req.amount),
            krwPrice: asset.krwPrice,
            krwValue: value,
            status,
            checks: checks as unknown as Prisma.InputJsonValue,
            travelRule,
            policyVersion: policy.version,
          },
        });
        if (status !== 'rejected')
          await this.ledger.post(
            tx,
            'withdrawal_hold',
            `withdrawal:${w.id}`,
            holdEntries(w),
          );
        if (status === 'queued')
          await this.safe.enqueue(
            tx,
            'withdrawal',
            w.id,
            this.safe.withdrawalCall(asset, to, req.amount),
            at,
          );
        return w.id;
      });
      return { withdrawal: await this.get(id), created: true };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        const raced = await this.find(req.accountId, req.requestId);
        if (raced) return { withdrawal: this.same(raced, req), created: false };
      }
      throw err;
    }
  }

  // An operator lets a flagged withdrawal through: it joins the Safe queue.
  async approve(id: number, note: string): Promise<WithdrawalView> {
    await this.safe.requireDeployed();
    const at = await this.safe.point();
    await this.db.$transaction(async (tx) => {
      const w = await this.lock(tx, id);
      if (w.status !== 'review')
        throw new ConflictException(`withdrawal ${id} is ${w.status}`);
      await tx.withdrawal.update({
        where: { id },
        data: { status: 'queued', reason: `approved in review: ${note}` },
      });
      await this.safe.enqueue(
        tx,
        'withdrawal',
        id,
        this.safe.withdrawalCall(w.asset, w.toAddress, big(w.amount)),
        at,
      );
    });
    return this.get(id);
  }

  async reject(id: number, note: string): Promise<WithdrawalView> {
    await this.db.$transaction(async (tx) => {
      const w = await this.lock(tx, id);
      if (w.status !== 'review')
        throw new ConflictException(`withdrawal ${id} is ${w.status}`);
      await tx.withdrawal.update({
        where: { id },
        data: { status: 'rejected', reason: `rejected in review: ${note}` },
      });
      await this.ledger.post(
        tx,
        'withdrawal_release',
        `withdrawal:${id}`,
        releaseEntries(w),
      );
    });
    return this.get(id);
  }

  // Stops a withdrawal before it is executed. One in review is released at once. One in the Safe
  // queue keeps its hold until a cancel at its nonce is executed: until then, the signatures already
  // collected could still execute it.
  async cancel(id: number, note: string): Promise<WithdrawalView> {
    const block = await this.chainBlock();
    await this.db.$transaction(async (tx) => {
      const w = await this.lock(tx, id);
      if (w.status === 'review') {
        await tx.withdrawal.update({
          where: { id },
          data: { status: 'cancelled', reason: `cancelled: ${note}` },
        });
        await this.ledger.post(
          tx,
          'withdrawal_release',
          `withdrawal:${id}`,
          releaseEntries(w),
        );
        return;
      }
      if (w.status !== 'queued')
        throw new ConflictException(`withdrawal ${id} is ${w.status}`);
      await this.stopQueued(tx, w, `cancelled: ${note}`, block);
    });
    return this.get(id);
  }

  // Replaces the withdrawal's Safe transaction with a cancel at the same nonce.
  async stopQueued(
    tx: Prisma.TransactionClient,
    w: Withdrawal,
    reason: string,
    block: bigint,
  ): Promise<void> {
    const live = await tx.safeTx.findFirst({
      where: {
        withdrawalId: w.id,
        kind: 'withdrawal',
        status: { not: 'replaced' },
      },
    });
    if (!live)
      throw new Error(
        `withdrawal ${w.id} is queued without a Safe transaction`,
      );
    if (live.status === 'sent' || live.status === 'executed')
      throw new ConflictException(`withdrawal ${w.id} is being executed`);
    await tx.safeTx.update({
      where: { id: live.id },
      data: { status: 'replaced' },
    });
    await tx.withdrawal.update({
      where: { id: w.id },
      data: { status: 'cancelling', reason },
    });
    await this.safe.cancelAt(tx, live, block);
  }

  async get(id: number): Promise<WithdrawalView> {
    const w = await this.db.withdrawal.findUnique({ where: { id }, include });
    if (!w) throw new NotFoundException(`withdrawal ${id} not found`);
    return view(w);
  }

  async list(accountId?: number): Promise<WithdrawalView[]> {
    const rows = await this.db.withdrawal.findMany({
      where: accountId ? { accountId } : {},
      include,
      orderBy: { id: 'desc' },
      take: 200,
    });
    return rows.map(view);
  }

  // A service address: a deposit address, the treasury or the gas wallet.
  async isInternal(
    tx: Prisma.TransactionClient,
    address: string,
  ): Promise<boolean> {
    const own = [this.signer.treasury, this.signer.gas?.address]
      .filter((a): a is `0x${string}` => !!a)
      .map((a) => a.toLowerCase());
    if (own.includes(address)) return true;
    return (await tx.depositAddress.count({ where: { address } })) > 0;
  }

  private async lock(
    tx: Prisma.TransactionClient,
    id: number,
  ): Promise<Withdrawal & { asset: Asset }> {
    await tx.$queryRaw`SELECT id FROM withdrawals WHERE id = ${id} FOR UPDATE`;
    const w = await tx.withdrawal.findUnique({
      where: { id },
      include: { asset: true },
    });
    if (!w) throw new NotFoundException(`withdrawal ${id} not found`);
    return w;
  }

  private chainBlock(): Promise<bigint> {
    return this.safe.blockNumber();
  }

  private async find(
    accountId: number,
    requestId: string,
  ): Promise<Row | null> {
    return this.db.withdrawal.findUnique({
      where: { accountId_requestId: { accountId, requestId } },
      include,
    });
  }

  // The same requestId must mean the same withdrawal.
  private same(w: Row, req: WithdrawalRequest): WithdrawalView {
    if (
      w.assetId !== req.assetId ||
      w.toAddress !== req.to.toLowerCase() ||
      big(w.amount) !== req.amount
    )
      throw new ConflictException(
        `requestId ${req.requestId} was used for a different withdrawal`,
      );
    return view(w);
  }
}
