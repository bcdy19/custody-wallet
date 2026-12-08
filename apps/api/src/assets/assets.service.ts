import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { erc20Abi, getAddress, type Address } from 'viem';
import { ChainService } from '../chain/chain.service.js';
import { dec } from '../common/amount.js';
import { PrismaService } from '../db/prisma.service.js';

export interface AssetView {
  id: number;
  symbol: string;
  decimals: number;
  contract: string | null;
  krwPrice: string | null;
}

const select = {
  id: true,
  symbol: true,
  decimals: true,
  contract: true,
  krwPrice: true,
} as const;
const view = (
  a: Omit<AssetView, 'krwPrice'> & { krwPrice: bigint | null },
): AssetView => ({
  ...a,
  krwPrice: a.krwPrice?.toString() ?? null,
});

@Injectable()
export class AssetsService {
  constructor(
    private readonly db: PrismaService,
    private readonly chain: ChainService,
  ) {}

  async list(): Promise<AssetView[]> {
    const rows = await this.db.asset.findMany({
      orderBy: { id: 'asc' },
      select,
    });
    return rows.map(view);
  }

  // Won per whole unit, used for withdrawal limits and the Travel Rule threshold.
  async setPrice(id: number, krw: bigint): Promise<AssetView> {
    const found = await this.db.asset.findUnique({ where: { id } });
    if (!found) throw new NotFoundException(`asset ${id} not found`);
    return view(
      await this.db.asset.update({
        where: { id },
        data: { krwPrice: krw },
        select,
      }),
    );
  }

  // Registers an ERC-20 by reading its symbol and decimals from the chain.
  async register(
    contract: string,
    sweepMin = 0n,
  ): Promise<{ asset: AssetView; created: boolean }> {
    const address = getAddress(contract) as Address;
    const existing = await this.db.asset.findUnique({
      where: { contract: address.toLowerCase() },
      select,
    });
    if (existing) return { asset: view(existing), created: false };
    const code = await this.chain.client.getCode({ address });
    if (!code || code === '0x')
      throw new BadRequestException(`no contract at ${address}`);
    const [symbol, decimals] = await Promise.all([
      this.chain.client.readContract({
        address,
        abi: erc20Abi,
        functionName: 'symbol',
      }),
      this.chain.client.readContract({
        address,
        abi: erc20Abi,
        functionName: 'decimals',
      }),
    ]);
    const asset = await this.db.asset.create({
      data: {
        symbol,
        decimals,
        contract: address.toLowerCase(),
        sweepMin: dec(sweepMin),
      },
      select,
    });
    return { asset: view(asset), created: true };
  }
}
