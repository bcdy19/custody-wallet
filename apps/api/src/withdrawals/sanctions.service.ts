import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../db/prisma.service.js';

export interface SanctionView {
  address: string;
  source: string;
  addedAt: string;
}

@Injectable()
export class SanctionsService {
  constructor(private readonly db: PrismaService) {}

  async list(): Promise<SanctionView[]> {
    const rows = await this.db.sanctionedAddress.findMany({
      orderBy: { addedAt: 'desc' },
    });
    return rows.map((r) => ({
      address: r.address,
      source: r.source,
      addedAt: r.addedAt.toISOString(),
    }));
  }

  async add(addresses: string[], source: string): Promise<{ added: number }> {
    const { count } = await this.db.sanctionedAddress.createMany({
      data: addresses.map((a) => ({ address: a.toLowerCase(), source })),
      skipDuplicates: true,
    });
    return { added: count };
  }

  async remove(address: string): Promise<void> {
    const { count } = await this.db.sanctionedAddress.deleteMany({
      where: { address: address.toLowerCase() },
    });
    if (count === 0) throw new NotFoundException(`${address} is not listed`);
  }
}
