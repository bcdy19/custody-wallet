import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { parseAbiItem, type Block, type Hash, type Transaction } from 'viem';
import { ChainService } from '../chain/chain.service.js';
import type { Env } from '../config/env.js';
import { big, dec } from '../common/amount.js';
import { PrismaService } from '../db/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import {
  customerAccount,
  LedgerService,
  walletAccount,
} from '../ledger/ledger.service.js';

const transferEvent = parseAbiItem(
  'event Transfer(address indexed from, address indexed to, uint256 value)',
);

// How far back a reorg is looked for, and how many scanned blocks are kept.
const REORG_WINDOW = 128n;

type FullBlock = Block<bigint, true, 'latest'>;

interface Seen {
  assetId: number;
  to: string;
  from: string;
  txHash: Hash;
  logIndex: number;
  amount: bigint;
}

export interface TickResult {
  scanned: number;
  found: number;
  confirmed: number;
  reorged: number;
}

@Injectable()
export class ScannerService {
  private readonly log = new Logger(ScannerService.name);
  private readonly confirmations: bigint;
  private readonly scanFrom?: bigint;
  readonly batch = 20n;

  constructor(
    config: ConfigService<Env, true>,
    private readonly chain: ChainService,
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
  ) {
    this.confirmations = BigInt(config.get('CONFIRMATIONS', { infer: true }));
    this.scanFrom = config.get('SCAN_FROM', { infer: true });
  }

  // Reads the blocks after the last scanned one (up to the head), then credits deposits that are deep
  // enough. A block whose parent is not the stored previous block starts a rewind instead.
  async tick(): Promise<TickResult> {
    const result: TickResult = {
      scanned: 0,
      found: 0,
      confirmed: 0,
      reorged: 0,
    };
    const head = await this.chain.client.getBlockNumber({ cacheTime: 0 });
    let last = await this.db.scannedBlock.findFirst({
      orderBy: { number: 'desc' },
    });
    const start = last ? last.number + 1n : (this.scanFrom ?? head);
    const end = head < start + this.batch - 1n ? head : start + this.batch - 1n;

    for (let n = start; n <= end; n++) {
      const block = (await this.chain.client.getBlock({
        blockNumber: n,
        includeTransactions: true,
      })) as FullBlock;
      if (last && block.parentHash !== last.hash) {
        result.reorged += await this.rewind(last.number);
        break;
      }
      result.found += await this.ingest(block);
      result.scanned++;
      last = {
        number: n,
        hash: block.hash,
        parentHash: block.parentHash,
        scannedAt: new Date(),
      };
    }
    result.confirmed = await this.confirm();
    return result;
  }

  // Walks back from the last scanned block to the newest one still on the chain, and undoes what
  // was recorded above it: pending deposits become reorged, credited ones are reversed.
  private async rewind(from: bigint): Promise<number> {
    const stored = await this.db.scannedBlock.findMany({
      where: { number: { lte: from, gt: from - REORG_WINDOW } },
      orderBy: { number: 'desc' },
    });
    let ancestor: bigint | undefined;
    for (const s of stored) {
      const canonical = await this.chain.client.getBlock({
        blockNumber: s.number,
      });
      if (canonical.hash === s.hash) {
        ancestor = s.number;
        break;
      }
    }
    if (ancestor === undefined) {
      throw new Error(
        `reorg deeper than ${REORG_WINDOW} blocks below ${from}; scanning stopped for manual review`,
      );
    }
    const keep = ancestor;
    const undone = await this.db.$transaction(async (tx) => {
      const gone = await tx.deposit.findMany({
        where: {
          blockNumber: { gt: keep },
          status: { in: ['pending', 'confirmed'] },
        },
        include: { depositAddress: true },
      });
      for (const d of gone) {
        if (d.status === 'confirmed') {
          const amount = big(d.amount);
          await this.ledger.post(tx, 'deposit_reversal', `deposit:${d.id}`, [
            {
              account: walletAccount(d.depositAddress.address),
              assetId: d.assetId,
              amount: -amount,
            },
            {
              account: customerAccount(d.depositAddress.accountId),
              assetId: d.assetId,
              amount,
            },
          ]);
        }
        await tx.deposit.update({
          where: { id: d.id },
          data: { status: d.status === 'confirmed' ? 'reversed' : 'reorged' },
        });
      }
      await tx.scannedBlock.deleteMany({ where: { number: { gt: keep } } });
      return gone;
    });
    this.log.warn(
      `reorg: blocks after ${keep} replaced; ${undone.length} deposit(s) undone` +
        (undone.some((d) => d.status === 'confirmed')
          ? ', including credited ones'
          : ''),
    );
    return undone.length;
  }

  // Records one block: the block itself (its number is the primary key, so two scanners cannot both
  // record it) and every transfer in it that lands on a deposit address.
  private async ingest(block: FullBlock): Promise<number> {
    const assets = await this.db.asset.findMany();
    const native = assets.find((a) => a.contract === null);
    const tokens = new Map(
      assets.filter((a) => a.contract).map((a) => [a.contract as string, a.id]),
    );

    const seen: Seen[] = [];
    if (native) {
      for (const t of block.transactions as Transaction[]) {
        if (t.to && t.value > 0n) {
          seen.push({
            assetId: native.id,
            to: t.to.toLowerCase(),
            from: t.from.toLowerCase(),
            txHash: t.hash,
            logIndex: -1,
            amount: t.value,
          });
        }
      }
    }
    if (tokens.size > 0) {
      const logs = await this.chain.client.getLogs({
        address: [...tokens.keys()] as `0x${string}`[],
        event: transferEvent,
        blockHash: block.hash,
      });
      for (const l of logs) {
        const { from, to, value } = l.args;
        if (!from || !to || !value) continue;
        seen.push({
          assetId: tokens.get(l.address.toLowerCase()) as number,
          to: to.toLowerCase(),
          from: from.toLowerCase(),
          txHash: l.transactionHash,
          logIndex: l.logIndex,
          amount: value,
        });
      }
    }

    const ours = seen.length
      ? await this.db.depositAddress.findMany({
          where: { address: { in: [...new Set(seen.map((s) => s.to))] } },
        })
      : [];
    const byAddress = new Map(ours.map((a) => [a.address, a.id]));
    let deposits = seen.filter((s) => byAddress.has(s.to));

    // The gas wallet's top-ups land on deposit addresses too. They are the service's own money and are
    // booked by the sweep; crediting them to the customer would count them twice. Each top-up is
    // stored before it is broadcast, so it is known by the time its block is read.
    if (deposits.length) {
      const topups = await this.db.sweep.findMany({
        where: { topupTx: { in: [...new Set(deposits.map((d) => d.txHash))] } },
        select: { topupTx: true },
      });
      const own = new Set(topups.map((t) => t.topupTx));
      deposits = deposits.filter((d) => !own.has(d.txHash));
    }

    // A native transfer moves value only if its transaction succeeded.
    const nativeTx = [
      ...new Set(
        deposits.filter((d) => d.logIndex === -1).map((d) => d.txHash),
      ),
    ];
    if (nativeTx.length) {
      const failed = new Set<string>();
      for (const hash of nativeTx) {
        const r = await this.chain.client.getTransactionReceipt({ hash });
        if (r.status !== 'success') failed.add(hash);
      }
      deposits = deposits.filter(
        (d) => d.logIndex !== -1 || !failed.has(d.txHash),
      );
    }

    try {
      await this.db.$transaction([
        this.db.scannedBlock.create({
          data: {
            number: block.number,
            hash: block.hash,
            parentHash: block.parentHash,
          },
        }),
        this.db.deposit.createMany({
          data: deposits.map((d) => ({
            assetId: d.assetId,
            depositAddressId: byAddress.get(d.to) as number,
            txHash: d.txHash,
            logIndex: d.logIndex,
            blockNumber: block.number,
            blockHash: block.hash,
            fromAddress: d.from,
            amount: dec(d.amount),
          })),
          skipDuplicates: true,
        }),
        this.db.scannedBlock.deleteMany({
          where: { number: { lte: block.number - REORG_WINDOW } },
        }),
      ]);
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return 0; // another scanner recorded this block first
      }
      throw err;
    }
    if (deposits.length) {
      this.log.log(`block ${block.number}: ${deposits.length} deposit(s)`);
    }
    return deposits.length;
  }

  // Credits pending deposits that are at least CONFIRMATIONS deep below the last scanned block. Depth
  // counts only blocks whose parent links were checked, never the RPC head.
  private async confirm(): Promise<number> {
    const last = await this.db.scannedBlock.findFirst({
      orderBy: { number: 'desc' },
    });
    if (!last) return 0;
    const deepest = last.number - this.confirmations + 1n;
    const ready = await this.db.deposit.findMany({
      where: { status: 'pending', blockNumber: { lte: deepest } },
      include: { depositAddress: true },
      orderBy: { id: 'asc' },
    });
    let credited = 0;
    for (const d of ready) {
      const done = await this.db.$transaction(async (tx) => {
        const claimed = await tx.deposit.updateMany({
          where: { id: d.id, status: 'pending' },
          data: { status: 'confirmed' },
        });
        if (claimed.count === 0) return false;
        const amount = big(d.amount);
        await this.ledger.post(tx, 'deposit', `deposit:${d.id}`, [
          {
            account: walletAccount(d.depositAddress.address),
            assetId: d.assetId,
            amount,
          },
          {
            account: customerAccount(d.depositAddress.accountId),
            assetId: d.assetId,
            amount: -amount,
          },
        ]);
        return true;
      });
      if (done) credited++;
    }
    return credited;
  }
}
