import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  encodeFunctionData,
  erc20Abi,
  recoverAddress,
  type Address,
  type Hash,
  type Hex,
} from 'viem';
import { ChainService } from '../chain/chain.service.js';
import { big, dec } from '../common/amount.js';
import { SafeAbi } from '../contracts/Safe.js';
import { PrismaService } from '../db/prisma.service.js';
import {
  Prisma,
  type Asset,
  type SafeTx,
  type SafeTxKind,
} from '../generated/prisma/client.js';
import { SignerService } from '../keys/signer.service.js';
import {
  normalizeSignature,
  safeTxHash,
  safeTxTypedData,
  type SafeCall,
} from './safe.js';

export interface SafeTxView {
  id: number;
  nonce: number;
  kind: SafeTxKind;
  withdrawalId: number | null;
  to: string;
  value: string;
  data: string;
  safeTxHash: string;
  status: SafeTx['status'];
  execTx: string | null;
  error: string | null;
  signatures: { signer: string; createdAt: string }[];
  createdAt: string;
}

export interface SafeInfo {
  address: string | null;
  deployed: boolean;
  owners: string[];
  threshold: number;
  nonce: number | null;
}

// What enqueue needs from the chain, read before the database transaction opens.
export interface ChainPoint {
  nonce: number;
  block: bigint;
}

type WithSignatures = Prisma.SafeTxGetPayload<{
  include: { signatures: true };
}>;

export function safeTxView(t: WithSignatures): SafeTxView {
  return {
    id: t.id,
    nonce: t.nonce,
    kind: t.kind,
    withdrawalId: t.withdrawalId,
    to: t.to,
    value: t.value.toFixed(0),
    data: t.data,
    safeTxHash: t.safeTxHash,
    status: t.status,
    execTx: t.execTx,
    error: t.error,
    signatures: t.signatures
      .sort((a, b) => a.id - b.id)
      .map((s) => ({ signer: s.signer, createdAt: s.createdAt.toISOString() })),
    createdAt: t.createdAt.toISOString(),
  };
}

// The treasury Safe as the service sees it: its owners and nonce on chain, and the queue of
// transactions waiting for signatures or execution in the database.
@Injectable()
export class SafeService {
  private seenDeployed = false;

  constructor(
    private readonly chain: ChainService,
    private readonly db: PrismaService,
    private readonly signer: SignerService,
  ) {}

  get address(): Address | undefined {
    return this.signer.treasury;
  }

  private get safe(): Address {
    if (!this.signer.treasury)
      throw new ServiceUnavailableException('no treasury Safe configured');
    return this.signer.treasury;
  }

  async deployed(): Promise<boolean> {
    if (this.seenDeployed) return true;
    if (!this.signer.treasury) return false;
    const code = await this.chain.client.getCode({
      address: this.signer.treasury,
    });
    this.seenDeployed = !!code && code !== '0x';
    return this.seenDeployed;
  }

  async requireDeployed(): Promise<void> {
    if (!(await this.deployed()))
      throw new ServiceUnavailableException(
        `treasury Safe ${this.signer.treasury ?? ''} is not deployed`.trim(),
      );
  }

  async onChainNonce(): Promise<number> {
    const n = await this.chain.client.readContract({
      address: this.safe,
      abi: SafeAbi,
      functionName: 'nonce',
    });
    return Number(n);
  }

  async owners(): Promise<{ owners: Address[]; threshold: number }> {
    const [owners, threshold] = await Promise.all([
      this.chain.client.readContract({
        address: this.safe,
        abi: SafeAbi,
        functionName: 'getOwners',
      }),
      this.chain.client.readContract({
        address: this.safe,
        abi: SafeAbi,
        functionName: 'getThreshold',
      }),
    ]);
    return { owners: [...owners], threshold: Number(threshold) };
  }

  async info(): Promise<SafeInfo> {
    if (!this.signer.treasury || !(await this.deployed())) {
      return {
        address: this.signer.treasury ?? null,
        deployed: false,
        owners: [],
        threshold: 0,
        nonce: null,
      };
    }
    const [{ owners, threshold }, nonce] = await Promise.all([
      this.owners(),
      this.onChainNonce(),
    ]);
    return { address: this.safe, deployed: true, owners, threshold, nonce };
  }

  blockNumber(): Promise<bigint> {
    return this.chain.client.getBlockNumber({ cacheTime: 0 });
  }

  async point(): Promise<ChainPoint> {
    const [nonce, block] = await Promise.all([
      this.onChainNonce(),
      this.chain.client.getBlockNumber({ cacheTime: 0 }),
    ]);
    return { nonce, block };
  }

  withdrawalCall(
    asset: Asset,
    to: string,
    amount: bigint,
  ): Omit<SafeCall, 'nonce'> {
    if (!asset.contract)
      return { to: to as Address, value: amount, data: '0x' };
    return {
      to: asset.contract as Address,
      value: 0n,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: 'transfer',
        args: [to as Address, amount],
      }),
    };
  }

  // Hands out the next nonce and stores the transaction, inside the caller's database transaction.
  // The counter never goes below the Safe's on-chain nonce, so nonces used outside the service are
  // skipped.
  async enqueue(
    tx: Prisma.TransactionClient,
    kind: SafeTxKind,
    withdrawalId: number,
    call: Omit<SafeCall, 'nonce'>,
    at: ChainPoint,
  ): Promise<SafeTx> {
    const safe = this.safe.toLowerCase();
    await tx.$executeRaw`
      INSERT INTO safe_nonces (safe, next_nonce) VALUES (${safe}, ${at.nonce}) ON CONFLICT DO NOTHING`;
    const [{ nonce }] = await tx.$queryRaw<{ nonce: number }[]>`
      UPDATE safe_nonces SET next_nonce = greatest(next_nonce, ${at.nonce}) + 1
      WHERE safe = ${safe} RETURNING next_nonce - 1 AS nonce`;
    return this.store(
      tx,
      kind,
      withdrawalId,
      { ...call, nonce: BigInt(nonce) },
      at.block,
    );
  }

  // A zero-value call from the Safe to itself at the nonce of a transaction being stopped. Once it is
  // executed the nonce is used, and signatures collected for the stopped transaction are worthless.
  async cancelAt(
    tx: Prisma.TransactionClient,
    original: SafeTx,
    block: bigint,
  ): Promise<SafeTx> {
    return this.store(
      tx,
      'cancel',
      original.withdrawalId!,
      { to: this.safe, value: 0n, data: '0x', nonce: BigInt(original.nonce) },
      block,
    );
  }

  private store(
    tx: Prisma.TransactionClient,
    kind: SafeTxKind,
    withdrawalId: number,
    call: SafeCall,
    block: bigint,
  ): Promise<SafeTx> {
    return tx.safeTx.create({
      data: {
        safe: this.safe.toLowerCase(),
        nonce: Number(call.nonce),
        kind,
        withdrawalId,
        to: call.to.toLowerCase(),
        value: dec(call.value),
        data: call.data,
        safeTxHash: safeTxHash(this.chain.chainId, this.safe, call),
        status: 'signing',
        fromBlock: block,
      },
    });
  }

  call(t: SafeTx): SafeCall {
    return {
      to: t.to as Address,
      value: big(t.value),
      data: t.data as Hex,
      nonce: BigInt(t.nonce),
    };
  }

  // EIP-712 typed data an owner signs, with numbers as strings for JSON.
  typedData(t: SafeTx) {
    const typed = safeTxTypedData(
      this.chain.chainId,
      t.safe as Address,
      this.call(t),
    );
    const m = typed.message;
    return {
      ...typed,
      message: {
        ...m,
        value: m.value.toString(),
        safeTxGas: '0',
        baseGas: '0',
        gasPrice: '0',
        nonce: m.nonce.toString(),
      },
    };
  }

  async get(id: number): Promise<WithSignatures> {
    const t = await this.db.safeTx.findUnique({
      where: { id },
      include: { signatures: true },
    });
    if (!t) throw new NotFoundException(`Safe transaction ${id} not found`);
    return t;
  }

  async queue(): Promise<SafeTxView[]> {
    const rows = await this.db.safeTx.findMany({
      where: this.signer.treasury
        ? { safe: this.signer.treasury.toLowerCase() }
        : {},
      include: { signatures: true },
      orderBy: [{ nonce: 'desc' }, { id: 'desc' }],
      take: 100,
    });
    return rows.map(safeTxView);
  }

  // Records an owner's signature. The signer is recovered from the signature, so a caller cannot
  // sign for someone else; it has to be an owner of the Safe right now.
  async addSignature(id: number, signature: Hex): Promise<SafeTxView> {
    const t = await this.get(id);
    if (t.status !== 'signing' && t.status !== 'ready')
      throw new ConflictException(`Safe transaction ${id} is ${t.status}`);
    let sig: Hex;
    let signer: Address;
    try {
      sig = normalizeSignature(signature);
      signer = await recoverAddress({
        hash: t.safeTxHash as Hash,
        signature: sig,
      });
    } catch (err) {
      throw new BadRequestException(`bad signature: ${(err as Error).message}`);
    }
    const { owners, threshold } = await this.owners();
    if (!owners.some((o) => o.toLowerCase() === signer.toLowerCase()))
      throw new BadRequestException(
        `${signer} is not an owner of the treasury Safe`,
      );
    await this.db.$transaction(async (tx) => {
      await tx.safeSignature.upsert({
        where: {
          safeTxId_signer: { safeTxId: id, signer: signer.toLowerCase() },
        },
        create: { safeTxId: id, signer: signer.toLowerCase(), signature: sig },
        update: {},
      });
      const count = await tx.safeSignature.count({ where: { safeTxId: id } });
      if (count >= threshold)
        await tx.safeTx.updateMany({
          where: { id, status: 'signing' },
          data: { status: 'ready' },
        });
    });
    return safeTxView(await this.get(id));
  }
}
