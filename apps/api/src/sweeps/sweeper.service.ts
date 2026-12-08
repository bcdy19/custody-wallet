import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  encodeFunctionData,
  erc20Abi,
  type Address,
  type Hash,
  type Hex,
  type TransactionReceipt,
} from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { ChainService } from '../chain/chain.service.js';
import { big, dec } from '../common/amount.js';
import type { Env } from '../config/env.js';
import { PrismaService } from '../db/prisma.service.js';
import { Prisma, type Sweep } from '../generated/prisma/client.js';
import { SignerService } from '../keys/signer.service.js';
import {
  LedgerService,
  walletAccount,
  type Entry,
} from '../ledger/ledger.service.js';
import { LeaseService } from '../workers/lease.service.js';

export const GAS_EXPENSE = 'expense:gas';
export const GAS_WALLET_LEASE = 'gas-wallet';
const ETH_TRANSFER_GAS = 21_000n;

interface Fees {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

type OpenSweep = Prisma.SweepGetPayload<{
  include: { depositAddress: true; asset: true };
}>;

export interface SweepTick {
  planned: number;
  advanced: number;
}

@Injectable()
export class SweeperService {
  private readonly log = new Logger(SweeperService.name);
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
  ) {
    this.confirmations = BigInt(config.get('CONFIRMATIONS', { infer: true }));
    this.resendAfterMs = config.get('RESEND_AFTER_MS', { infer: true });
    this.leaseTtlMs = config.get('LEASE_TTL_MS', { infer: true });
  }

  tick(): Promise<SweepTick> {
    return this.signer.withGasWallet(() => this.run());
  }

  private async run(): Promise<SweepTick> {
    if (!this.signer.available) return { planned: 0, advanced: 0 };
    // Shared with the Safe executor: one instance at a time sends from the gas wallet.
    if (!(await this.lease.acquire(GAS_WALLET_LEASE, this.leaseTtlMs)))
      return { planned: 0, advanced: 0 };
    const open = await this.db.sweep.findMany({
      where: { status: { in: ['topup_sent', 'sweep_sent'] } },
      include: { depositAddress: true, asset: true },
      orderBy: { id: 'asc' },
    });
    let advanced = 0;
    for (const s of open) {
      if (await this.advance(s)) advanced++;
    }
    return { planned: await this.plan(), advanced };
  }

  // Starts a sweep for each deposit address holding confirmed funds above the asset's minimum. Tokens
  // go first; ETH is swept only from an address with no token left to move, since a token sweep needs
  // that ETH for gas.
  private async plan(): Promise<number> {
    const holdings = await this.db.$queryRaw<
      {
        address_id: number;
        hd_index: number;
        address: string;
        asset_id: number;
        balance: string;
      }[]
    >`
      SELECT d.id AS address_id, d.hd_index, d.address, e.asset_id, sum(e.amount)::text AS balance
      FROM ledger_entries e
      JOIN deposit_addresses d ON e.account = 'wallet:' || d.address
      WHERE NOT EXISTS (
        SELECT 1 FROM sweeps s WHERE s.deposit_address_id = d.id AND s.status IN ('topup_sent', 'sweep_sent'))
      -- After n failures in a row the address waits 30s * 2^(n-1), up to 10 minutes, so a sweep that keeps
      -- reverting does not spend gas every tick.
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT count(*) AS n, max(f.updated_at) AS last FROM sweeps f
          WHERE f.deposit_address_id = d.id AND f.status = 'failed'
            AND f.id > coalesce(
              (SELECT max(x.id) FROM sweeps x WHERE x.deposit_address_id = d.id AND x.status <> 'failed'), 0)
        ) streak
        WHERE streak.n > 0
          AND streak.last > now() - least(interval '10 minutes', interval '30 seconds' * power(2, least(streak.n - 1, 7))))
      GROUP BY d.id, d.hd_index, d.address, e.asset_id
      HAVING sum(e.amount) > 0
      ORDER BY d.id, e.asset_id`;
    if (holdings.length === 0) return 0;
    const assets = new Map(
      (await this.db.asset.findMany()).map((a) => [a.id, a]),
    );
    const fees = await this.fees();

    const byAddress = new Map<number, typeof holdings>();
    for (const h of holdings)
      byAddress.set(h.address_id, [...(byAddress.get(h.address_id) ?? []), h]);

    let started = 0;
    for (const rows of byAddress.values()) {
      const token = rows.find((r) => {
        const a = assets.get(r.asset_id);
        return a?.contract && BigInt(r.balance) >= big(a.sweepMin);
      });
      try {
        if (token) {
          await this.startToken(
            token,
            assets.get(token.asset_id)!.contract as Address,
            fees,
          );
          started++;
          continue;
        }
        const eth = rows.find((r) => assets.get(r.asset_id)?.contract === null);
        if (eth) {
          const gas = await this.ethGas(eth.address as Address);
          const value = BigInt(eth.balance) - gas * fees.maxFeePerGas;
          if (value > 0n && value >= big(assets.get(eth.asset_id)!.sweepMin)) {
            await this.startEth(eth, value, gas, fees);
            started++;
          }
        }
      } catch (err) {
        this.log.error(
          `sweep from ${rows[0].address} not started: ${(err as Error).message}`,
        );
      }
    }
    return started;
  }

  // Token sweep: if the address lacks ETH for the transfer, the gas wallet tops it up first.
  private async startToken(
    h: {
      address_id: number;
      hd_index: number;
      address: string;
      asset_id: number;
      balance: string;
    },
    token: Address,
    fees: Fees,
  ): Promise<void> {
    const from = h.address as Address;
    const amount = BigInt(h.balance);
    const gas = await this.tokenGas(token, from, amount);
    const need = gas * fees.maxFeePerGas;
    // Gas may come only from ETH the ledger knows is there. Anything else on the address (a deposit
    // not yet confirmed, or funds that predate the service) is not ours to spend.
    const [onChain, booked] = await Promise.all([
      this.chain.client.getBalance({ address: from }),
      this.ledger.balances(walletAccount(from)),
    ]);
    const ledgerEth = booked.get(await this.ethAssetId()) ?? 0n;
    const have =
      ledgerEth < 0n ? 0n : ledgerEth < onChain ? ledgerEth : onChain;
    if (have >= need) {
      const sweep = await this.db.sweep.create({
        data: {
          depositAddressId: h.address_id,
          assetId: h.asset_id,
          amount: dec(amount),
          status: 'sweep_sent',
        },
      });
      await this.sendSweep(sweep.id, h.hd_index, token, amount, fees);
      return;
    }
    const gasWallet = this.signer.gas!;
    const { raw, hash } = await this.signer.sign(gasWallet, {
      to: from,
      value: need - have,
      nonce: await this.chain.client.getTransactionCount({
        address: gasWallet.address,
        blockTag: 'pending',
      }),
      gas: ETH_TRANSFER_GAS,
      ...fees,
    });
    await this.db.sweep.create({
      data: {
        depositAddressId: h.address_id,
        assetId: h.asset_id,
        amount: dec(amount),
        status: 'topup_sent',
        topupTx: hash,
        topupRaw: raw,
      },
    });
    await this.broadcast(raw, `top-up for ${from}`);
  }

  private async startEth(
    h: {
      address_id: number;
      hd_index: number;
      address: string;
      asset_id: number;
    },
    value: bigint,
    gas: bigint,
    fees: Fees,
  ): Promise<void> {
    const account = this.signer.depositAccount(h.hd_index);
    const { raw, hash } = await this.signer.sign(account, {
      to: this.signer.treasury!,
      value,
      nonce: await this.nonce(account),
      gas,
      ...fees,
    });
    await this.db.sweep.create({
      data: {
        depositAddressId: h.address_id,
        assetId: h.asset_id,
        amount: dec(value),
        status: 'sweep_sent',
        sweepTx: hash,
        sweepRaw: raw,
      },
    });
    await this.broadcast(raw, `ETH sweep from ${h.address}`);
  }

  // Signs the token transfer, stores it, then broadcasts it.
  private async sendSweep(
    id: number,
    hdIndex: number,
    token: Address,
    amount: bigint,
    fees: Fees,
  ) {
    const account = this.signer.depositAccount(hdIndex);
    const { raw, hash } = await this.signer.sign(account, {
      to: token,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [this.signer.treasury!, amount],
      }),
      nonce: await this.nonce(account),
      gas: await this.tokenGas(token, account.address, amount),
      ...fees,
    });
    await this.db.sweep.update({
      where: { id },
      data: {
        status: 'sweep_sent',
        sweepTx: hash,
        sweepRaw: raw,
        lastSentAt: new Date(),
      },
    });
    await this.broadcast(raw, `token sweep from ${account.address}`);
  }

  // Moves one open sweep forward from what the chain says about its current transaction.
  private async advance(s: OpenSweep): Promise<boolean> {
    const step = s.status === 'topup_sent' ? 'topup' : 'sweep';
    const hash = (step === 'topup' ? s.topupTx : s.sweepTx) as Hash | null;
    const raw = (step === 'topup' ? s.topupRaw : s.sweepRaw) as Hex | null;
    if (!hash || !raw) {
      // The top-up is booked but the transfer is not signed yet (signing failed or the process stopped).
      if (step === 'sweep' && s.asset.contract) {
        await this.sendSweep(
          s.id,
          s.depositAddress.hdIndex,
          s.asset.contract as Address,
          big(s.amount),
          await this.fees(),
        );
        return true;
      }
      return false;
    }

    const receipt = await this.receipt(hash);
    if (!receipt) {
      if (Date.now() - s.lastSentAt.getTime() >= this.resendAfterMs) {
        const err = await this.broadcast(
          raw,
          `resend ${step} of sweep ${s.id}`,
        );
        if (err && /nonce too low/i.test(err)) {
          // The nonce went to another transaction and this one can never be mined.
          await this.finish(
            s,
            'failed',
            [],
            `${step} transaction replaced: ${err}`,
          );
          return true;
        }
        await this.db.sweep.update({
          where: { id: s.id },
          data: { lastSentAt: new Date() },
        });
      }
      return false;
    }

    const head = await this.chain.client.getBlockNumber({ cacheTime: 0 });
    if (head - receipt.blockNumber + 1n < this.confirmations) return false;

    const fee = receipt.gasUsed * receipt.effectiveGasPrice;
    const eth = await this.ethAssetId();
    const sender =
      step === 'topup' ? this.signer.gas!.address : s.depositAddress.address;
    const feeEntries: Entry[] = [
      { account: walletAccount(sender), assetId: eth, amount: -fee },
      { account: GAS_EXPENSE, assetId: eth, amount: fee },
    ];
    if (receipt.status !== 'success') {
      await this.finish(
        s,
        'failed',
        feeEntries,
        `${step} transaction reverted`,
        `sweep_${step}_failed`,
      );
      return true;
    }

    if (step === 'topup') {
      // Book the top-up and move to the transfer step together; the transfer is signed afterwards.
      const tx = await this.chain.client.getTransaction({ hash });
      const moved = await this.db.$transaction(async (db) => {
        const claimed = await db.sweep.updateMany({
          where: { id: s.id, status: 'topup_sent' },
          data: { status: 'sweep_sent' },
        });
        if (claimed.count === 0) return false;
        await this.ledger.post(db, 'sweep_topup', `sweep:${s.id}`, [
          ...feeEntries,
          { account: walletAccount(sender), assetId: eth, amount: -tx.value },
          {
            account: walletAccount(s.depositAddress.address),
            assetId: eth,
            amount: tx.value,
          },
        ]);
        return true;
      });
      if (moved) {
        await this.sendSweep(
          s.id,
          s.depositAddress.hdIndex,
          s.asset.contract as Address,
          big(s.amount),
          await this.fees(),
        );
      }
      return true;
    }

    const amount = big(s.amount);
    await this.finish(s, 'done', [
      ...feeEntries,
      {
        account: walletAccount(s.depositAddress.address),
        assetId: s.assetId,
        amount: -amount,
      },
      {
        account: walletAccount(this.signer.treasury!),
        assetId: s.assetId,
        amount,
      },
    ]);
    this.log.log(
      `sweep ${s.id}: ${s.asset.symbol} ${amount} from ${s.depositAddress.address} to treasury`,
    );
    return true;
  }

  // Closes a sweep and posts its journal in one transaction, only if it is still in the state read.
  private async finish(
    s: Sweep,
    status: 'done' | 'failed',
    entries: Entry[],
    error?: string,
    kind = 'sweep',
  ): Promise<void> {
    await this.db.$transaction(async (db) => {
      const moved = await db.sweep.updateMany({
        where: { id: s.id, status: s.status },
        data: { status, error },
      });
      if (moved.count === 1 && entries.length)
        await this.ledger.post(db, kind, `sweep:${s.id}`, entries);
    });
    if (error) this.log.warn(`sweep ${s.id} failed: ${error}`);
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

  private async receipt(hash: Hash): Promise<TransactionReceipt | undefined> {
    try {
      return await this.chain.client.getTransactionReceipt({ hash });
    } catch {
      return undefined;
    }
  }

  private async nonce(account: PrivateKeyAccount): Promise<number> {
    return this.chain.client.getTransactionCount({
      address: account.address,
      blockTag: 'pending',
    });
  }

  private async tokenGas(
    token: Address,
    from: Address,
    amount: bigint,
  ): Promise<bigint> {
    const estimate = await this.chain.client.estimateContractGas({
      account: from,
      address: token,
      abi: erc20Abi,
      functionName: 'transfer',
      args: [this.signer.treasury!, amount],
    });
    return estimate + estimate / 5n;
  }

  private fees(): Promise<Fees> {
    return this.chain.fees();
  }

  // A plain transfer costs 21,000 gas, but the treasury Safe runs its receive function (a delegatecall
  // and an event), so the gas comes from an estimate.
  private async ethGas(from: Address): Promise<bigint> {
    const code = await this.chain.client.getCode({
      address: this.signer.treasury!,
    });
    if (!code || code === '0x') return ETH_TRANSFER_GAS;
    // Estimated with a non-zero value: Safe 1.5.0 takes a cheaper path for an empty transfer, so an
    // estimate at 0 runs the real transfer out of gas.
    return this.chain.client.estimateGas({
      account: from,
      to: this.signer.treasury!,
      value: 1n,
    });
  }

  private async ethAssetId(): Promise<number> {
    const eth = await this.db.asset.findFirstOrThrow({
      where: { contract: null },
    });
    return eth.id;
  }
}
