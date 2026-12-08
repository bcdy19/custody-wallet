import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { erc20Abi, type Address, type Hash } from 'viem';
import { ChainService } from '../chain/chain.service.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../db/prisma.service.js';
import { SignerService } from '../keys/signer.service.js';
import { LedgerService, walletAccount } from '../ledger/ledger.service.js';

export const OPERATOR_EQUITY = 'equity:operator';

export interface ReconRow {
  account: string;
  asset: string;
  ledger: string;
  chain: string;
  diff: string;
}

@Injectable()
export class WalletsService {
  private readonly confirmations: bigint;

  constructor(
    config: ConfigService<Env, true>,
    private readonly chain: ChainService,
    private readonly db: PrismaService,
    private readonly ledger: LedgerService,
    private readonly signer: SignerService,
  ) {
    this.confirmations = BigInt(config.get('CONFIRMATIONS', { infer: true }));
  }

  info(): { gas: string | null; treasury: string | null; sweeping: boolean } {
    return {
      gas: this.signer.gas?.address ?? null,
      treasury: this.signer.treasury ?? null,
      sweeping: this.signer.available,
    };
  }

  // Books ETH the operator sent to the gas wallet, after checking the transaction on the chain.
  async recordGasFunding(
    txHash: Hash,
  ): Promise<{ amount: string; created: boolean }> {
    const gas = this.signer.gas?.address;
    if (!gas)
      throw new ServiceUnavailableException('no gas wallet (sweeping is off)');
    const existing = await this.db.journal.findUnique({
      where: { kind_ref: { kind: 'gas_funding', ref: txHash.toLowerCase() } },
      include: { entries: true },
    });
    if (existing) {
      const credit = existing.entries.find(
        (e) => e.account === walletAccount(gas),
      );
      return {
        amount: credit ? credit.amount.toFixed(0) : '0',
        created: false,
      };
    }
    const [tx, receipt, head] = await Promise.all([
      this.chain.client.getTransaction({ hash: txHash }).catch(() => undefined),
      this.chain.client
        .getTransactionReceipt({ hash: txHash })
        .catch(() => undefined),
      this.chain.client.getBlockNumber({ cacheTime: 0 }),
    ]);
    if (!tx || !receipt)
      throw new BadRequestException(`${txHash} is not in a block`);
    if (tx.to?.toLowerCase() !== gas.toLowerCase()) {
      throw new BadRequestException(
        `${txHash} does not pay the gas wallet ${gas}`,
      );
    }
    if (receipt.status !== 'success' || tx.value === 0n) {
      throw new BadRequestException(`${txHash} moved no ETH`);
    }
    if (head - receipt.blockNumber + 1n < this.confirmations) {
      throw new BadRequestException(
        `${txHash} is not ${this.confirmations} blocks deep yet`,
      );
    }
    const eth = await this.db.asset.findFirstOrThrow({
      where: { contract: null },
    });
    await this.db.$transaction((db) =>
      this.ledger.post(db, 'gas_funding', txHash.toLowerCase(), [
        { account: walletAccount(gas), assetId: eth.id, amount: tx.value },
        { account: OPERATOR_EQUITY, assetId: eth.id, amount: -tx.value },
      ]),
    );
    return { amount: tx.value.toString(), created: true };
  }

  // Each wallet the ledger knows about, per asset: what the ledger says against what the chain holds.
  // A deposit address with deposits not yet credited shows the chain ahead by those amounts.
  async reconcile(): Promise<ReconRow[]> {
    const rows = await this.db.$queryRaw<
      { account: string; asset_id: number; sum: string }[]
    >`
      SELECT account, asset_id, sum(amount)::text AS sum FROM ledger_entries
      WHERE account LIKE 'wallet:%' GROUP BY account, asset_id ORDER BY account, asset_id`;
    const assets = new Map(
      (await this.db.asset.findMany()).map((a) => [a.id, a]),
    );
    const out: ReconRow[] = [];
    for (const r of rows) {
      const asset = assets.get(r.asset_id)!;
      const address = r.account.slice('wallet:'.length) as Address;
      const onChain = asset.contract
        ? await this.chain.client.readContract({
            address: asset.contract as Address,
            abi: erc20Abi,
            functionName: 'balanceOf',
            args: [address],
          })
        : await this.chain.client.getBalance({ address });
      const ledger = BigInt(r.sum);
      out.push({
        account: r.account,
        asset: asset.symbol,
        ledger: ledger.toString(),
        chain: onChain.toString(),
        diff: (onChain - ledger).toString(),
      });
    }
    return out;
  }
}
