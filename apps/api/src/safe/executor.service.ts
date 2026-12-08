import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Hash, type Hex, type TransactionReceipt } from 'viem';
import { ChainService } from '../chain/chain.service.js';
import { big } from '../common/amount.js';
import type { Env } from '../config/env.js';
import { SafeAbi } from '../contracts/Safe.js';
import { PrismaService } from '../db/prisma.service.js';
import type { SafeTx } from '../generated/prisma/client.js';
import { SignerService } from '../keys/signer.service.js';
import {
  LedgerService,
  PENDING_WITHDRAWALS,
  walletAccount,
  type Entry,
} from '../ledger/ledger.service.js';
import { GAS_EXPENSE, GAS_WALLET_LEASE } from '../sweeps/sweeper.service.js';
import { LeaseService } from '../workers/lease.service.js';
import {
  releaseEntries,
  WithdrawalsService,
} from '../withdrawals/withdrawals.service.js';
import { execTransactionData, packSignatures } from './safe.js';
import { SafeService } from './safe.service.js';

export interface ExecTick {
  sent: number;
  settled: number;
}

const LIVE_TX = ['signing', 'ready', 'sent'] as const;

// Executes the treasury Safe's queue in nonce order from the gas wallet, and settles the ledger from
// what the chain says. Execution is permissionless on a Safe; the owners' signatures are the approval.
@Injectable()
export class ExecutorService implements OnModuleInit {
  private readonly log = new Logger(ExecutorService.name);
  private readonly confirmations: bigint;
  private readonly resendAfterMs: number;
  private readonly leaseTtlMs: number;

  constructor(
    config: ConfigService<Env, true>,
    private readonly chain: ChainService,
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly signer: SignerService,
    private readonly lease: LeaseService,
    private readonly safe: SafeService,
    private readonly withdrawals: WithdrawalsService,
  ) {
    this.confirmations = BigInt(config.get('CONFIRMATIONS', { infer: true }));
    this.resendAfterMs = config.get('RESEND_AFTER_MS', { infer: true });
    this.leaseTtlMs = config.get('LEASE_TTL_MS', { infer: true });
  }

  tick(): Promise<ExecTick> {
    return this.signer.withGasWallet(() => this.run());
  }

  private async run(): Promise<ExecTick> {
    const idle = { sent: 0, settled: 0 };
    if (!this.signer.available || !(await this.safe.deployed())) return idle;
    if (!(await this.lease.acquire(GAS_WALLET_LEASE, this.leaseTtlMs)))
      return idle;
    const safe = this.signer.treasury!.toLowerCase();
    const nonce = await this.safe.onChainNonce();
    let settled = 0;

    for (const t of await this.db.safeTx.findMany({
      where: { safe, status: 'sent' },
      orderBy: { nonce: 'asc' },
    })) {
      if (await this.checkSent(t, nonce)) settled++;
    }

    // Nonces the Safe has moved past while the service still had live transactions on them.
    const stale = await this.db.safeTx.findMany({
      where: { safe, nonce: { lt: nonce }, status: { in: [...LIVE_TX] } },
      distinct: ['nonce'],
      select: { nonce: true },
      orderBy: { nonce: 'asc' },
    });
    for (const { nonce: n } of stale) {
      if (await this.resolveNonce(safe, n)) settled++;
    }

    const next = await this.db.safeTx.findFirst({
      where: { safe, nonce, status: 'ready' },
    });
    const sent = next ? await this.execute(next) : false;
    return { sent: sent ? 1 : 0, settled };
  }

  // Our execTransaction: settle it once deep enough, put it back in line if it reverted, or resend
  // the stored bytes if the node lost it.
  private async checkSent(t: SafeTx, chainNonce: number): Promise<boolean> {
    const receipt = await this.receipt(t.execTx as Hash);
    if (!receipt) {
      // The nonce went elsewhere; resolveNonce looks at what used it.
      if (chainNonce > t.nonce) return false;
      if (Date.now() - (t.lastSentAt?.getTime() ?? 0) >= this.resendAfterMs) {
        const err = await this.broadcast(
          t.execRaw as Hex,
          `resend Safe tx ${t.id}`,
        );
        await this.db.safeTx.update({
          where: { id: t.id },
          data:
            err && /nonce too low/i.test(err)
              ? {
                  status: 'ready',
                  execTx: null,
                  execRaw: null,
                  error: err.split('\n')[0],
                }
              : { lastSentAt: new Date() },
        });
      }
      return false;
    }
    if (!(await this.deep(receipt.blockNumber))) return false;
    const fee = this.feeEntries(receipt);
    if (receipt.status === 'success') return this.executed(t, fee);

    await this.db.$transaction(async (tx) => {
      const moved = await tx.safeTx.updateMany({
        where: { id: t.id, status: 'sent' },
        data: {
          status: 'ready',
          execTx: null,
          execRaw: null,
          error: 'execTransaction reverted',
        },
      });
      if (moved.count === 1)
        await this.ledger.post(tx, 'safe_exec_failed', `exec:${t.execTx}`, fee);
    });
    this.log.warn(`Safe tx ${t.id}: execTransaction ${t.execTx} reverted`);
    return true;
  }

  // Finds which transaction used nonce n. If one of ours, someone else executed it (or our receipt
  // was lost); otherwise the nonce went to a transaction the service does not know.
  private async resolveNonce(safe: string, n: number): Promise<boolean> {
    const txs = await this.db.safeTx.findMany({ where: { safe, nonce: n } });
    for (const t of txs.filter((t) => t.status === 'sent' && t.execTx)) {
      if (await this.receipt(t.execTx as Hash)) return false; // checkSent settles it
    }
    const logs = await this.chain.client.getContractEvents({
      address: this.signer.treasury!,
      abi: SafeAbi,
      eventName: 'ExecutionSuccess',
      args: { txHash: txs.map((t) => t.safeTxHash as Hash) },
      fromBlock: txs.reduce(
        (m, t) => (t.fromBlock < m ? t.fromBlock : m),
        txs[0].fromBlock,
      ),
      toBlock: 'latest',
    });
    const hit = logs[0];
    if (hit) {
      if (!(await this.deep(hit.blockNumber))) return false;
      const t = txs.find(
        (x) => x.safeTxHash === hit.args.txHash?.toLowerCase(),
      )!;
      this.log.warn(
        `Safe tx ${t.id} was executed outside the service in ${hit.transactionHash}`,
      );
      return this.executed(t, []);
    }
    await this.lost(safe, n);
    return true;
  }

  // Applies an executed Safe transaction to the withdrawal and the ledger.
  private async executed(t: SafeTx, fee: Entry[]): Promise<boolean> {
    const done = await this.db.$transaction(async (tx) => {
      const moved = await tx.safeTx.updateMany({
        where: { id: t.id, status: { not: 'executed' } },
        data: { status: 'executed', error: null },
      });
      if (moved.count === 0) return false;
      await tx.safeTx.updateMany({
        where: {
          safe: t.safe,
          nonce: t.nonce,
          id: { not: t.id },
          status: { in: [...LIVE_TX] },
        },
        data: { status: 'replaced' },
      });
      const w = await tx.withdrawal.findUniqueOrThrow({
        where: { id: t.withdrawalId! },
      });
      if (t.kind === 'withdrawal') {
        await tx.withdrawal.update({
          where: { id: w.id },
          data: { status: 'done' },
        });
        await this.ledger.post(tx, 'withdrawal', `withdrawal:${w.id}`, [
          {
            account: PENDING_WITHDRAWALS,
            assetId: w.assetId,
            amount: big(w.amount),
          },
          {
            account: walletAccount(t.safe),
            assetId: w.assetId,
            amount: -big(w.amount),
          },
          ...fee,
        ]);
      } else {
        await tx.withdrawal.update({
          where: { id: w.id },
          data: { status: 'cancelled' },
        });
        await this.ledger.post(
          tx,
          'withdrawal_release',
          `withdrawal:${w.id}`,
          releaseEntries(w),
        );
        if (fee.length)
          await this.ledger.post(tx, 'safe_cancel', `safe_tx:${t.id}`, fee);
      }
      return true;
    });
    if (done)
      this.log.log(`Safe tx ${t.id} (${t.kind}, nonce ${t.nonce}) executed`);
    return done;
  }

  // Nonce n was used by a transaction the service did not create. Signatures for n are worthless:
  // a queued withdrawal goes back in line at a new nonce, and one being cancelled is released.
  private async lost(safe: string, n: number): Promise<void> {
    const at = await this.safe.point();
    await this.db.$transaction(async (tx) => {
      const live = await tx.safeTx.findMany({
        where: { safe, nonce: n, status: { in: [...LIVE_TX] } },
      });
      await tx.safeTx.updateMany({
        where: { id: { in: live.map((t) => t.id) } },
        data: {
          status: 'replaced',
          error: `nonce ${n} was used by another transaction`,
        },
      });
      for (const id of new Set(live.map((t) => t.withdrawalId!))) {
        const w = await tx.withdrawal.findUniqueOrThrow({
          where: { id },
          include: { asset: true },
        });
        if (w.status === 'queued') {
          await this.safe.enqueue(
            tx,
            'withdrawal',
            w.id,
            this.safe.withdrawalCall(w.asset, w.toAddress, big(w.amount)),
            at,
          );
        } else if (w.status === 'cancelling') {
          await tx.withdrawal.update({
            where: { id },
            data: { status: 'cancelled' },
          });
          await this.ledger.post(
            tx,
            'withdrawal_release',
            `withdrawal:${id}`,
            releaseEntries(w),
          );
        }
      }
    });
    this.log.warn(`Safe nonce ${n} was used outside the service`);
  }

  // Executes the signed transaction at the Safe's current nonce. A withdrawal is checked again first:
  // the address may have been sanctioned or removed from the address book since it was approved.
  private async execute(t: SafeTx): Promise<boolean> {
    if (t.kind === 'withdrawal') {
      const problem = await this.recheck(t.withdrawalId!);
      if (problem) {
        const block = await this.safe.blockNumber();
        await this.db.$transaction(async (tx) => {
          // The same lock a cancel request takes, so the two cannot both put a cancel at the nonce.
          await tx.$queryRaw`SELECT id FROM withdrawals WHERE id = ${t.withdrawalId} FOR UPDATE`;
          const w = await tx.withdrawal.findUniqueOrThrow({
            where: { id: t.withdrawalId! },
          });
          if (w.status === 'queued')
            await this.withdrawals.stopQueued(
              tx,
              w,
              `stopped before execution: ${problem}`,
              block,
            );
        });
        this.log.warn(
          `withdrawal ${t.withdrawalId} stopped before execution: ${problem}`,
        );
        return false;
      }
    }

    const sigs = await this.db.safeSignature.findMany({
      where: { safeTxId: t.id },
    });
    const data = execTransactionData(this.safe.call(t), packSignatures(sigs));
    const gasWallet = this.signer.gas!;
    let gas: bigint;
    try {
      // Also the simulation: a Safe transaction that would revert (not enough funds in the treasury,
      // a signer who is no longer an owner) is not sent.
      gas = await this.chain.client.estimateGas({
        account: gasWallet.address,
        to: this.signer.treasury!,
        data,
      });
    } catch (err) {
      const error = `simulation failed: ${shortError(err)}`;
      if (error !== t.error)
        await this.db.safeTx.update({ where: { id: t.id }, data: { error } });
      return false;
    }
    const { raw, hash } = await this.signer.sign(gasWallet, {
      to: this.signer.treasury!,
      data,
      nonce: await this.chain.client.getTransactionCount({
        address: gasWallet.address,
        blockTag: 'pending',
      }),
      gas: gas + gas / 5n,
      ...(await this.chain.fees()),
    });
    const moved = await this.db.safeTx.updateMany({
      where: { id: t.id, status: 'ready' },
      data: {
        status: 'sent',
        execTx: hash,
        execRaw: raw,
        lastSentAt: new Date(),
        error: null,
      },
    });
    if (moved.count === 0) return false;
    await this.broadcast(raw, `execTransaction for Safe tx ${t.id}`);
    return true;
  }

  private async recheck(withdrawalId: number): Promise<string | undefined> {
    const w = await this.db.withdrawal.findUniqueOrThrow({
      where: { id: withdrawalId },
    });
    if (
      await this.db.sanctionedAddress.count({ where: { address: w.toAddress } })
    )
      return 'address is on the sanctions list';
    const entry = await this.db.withdrawalAddress.count({
      where: { accountId: w.accountId, address: w.toAddress, removedAt: null },
    });
    if (!entry) return 'address was removed from the address book';
    return undefined;
  }

  private feeEntries(receipt: TransactionReceipt): Entry[] {
    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    return [
      {
        account: walletAccount(this.signer.gas!.address),
        assetId: this.ethId!,
        amount: -fee,
      },
      { account: GAS_EXPENSE, assetId: this.ethId!, amount: fee },
    ];
  }

  private ethId?: number;

  async onModuleInit(): Promise<void> {
    const eth = await this.db.asset.findFirst({ where: { contract: null } });
    this.ethId = eth?.id;
  }

  private async deep(block: bigint): Promise<boolean> {
    const head = await this.chain.client.getBlockNumber({ cacheTime: 0 });
    return head - block + 1n >= this.confirmations;
  }

  private async receipt(hash: Hash): Promise<TransactionReceipt | undefined> {
    try {
      return await this.chain.client.getTransactionReceipt({ hash });
    } catch {
      return undefined;
    }
  }

  private async broadcast(raw: Hex, what: string): Promise<string | undefined> {
    try {
      await this.chain.client.sendRawTransaction({
        serializedTransaction: raw,
      });
      return undefined;
    } catch (err) {
      const message = (err as Error).message;
      if (/already known/i.test(message)) return undefined;
      this.log.warn(`${what}: ${message.split('\n')[0]}`);
      return message;
    }
  }
}

// The revert reason or first line of a viem error, e.g. "GS013" or "GS026".
function shortError(err: unknown): string {
  const e = err as {
    shortMessage?: string;
    message?: string;
    details?: string;
  };
  const gs = /GS\d{3}/.exec(`${e.details ?? ''} ${e.message ?? ''}`);
  return gs
    ? gs[0]
    : (e.shortMessage ?? e.message ?? String(err)).split('\n')[0];
}
