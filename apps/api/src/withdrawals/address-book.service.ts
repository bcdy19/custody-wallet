import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../db/prisma.service.js';
import {
  Prisma,
  type WalletType,
  type WithdrawalAddress,
} from '../generated/prisma/client.js';
import { WithdrawalsService } from './withdrawals.service.js';

export interface AddressEntryView {
  id: number;
  address: string;
  label: string;
  beneficiaryName: string | null;
  walletType: WalletType | null;
  vaspName: string | null;
  createdAt: string;
}

export interface AddressEntryInput {
  address: string;
  label: string;
  beneficiaryName?: string;
  walletType?: WalletType;
  vaspName?: string;
}

const view = (e: WithdrawalAddress): AddressEntryView => ({
  id: e.id,
  address: e.address,
  label: e.label,
  beneficiaryName: e.beneficiaryName,
  walletType: e.walletType,
  vaspName: e.vaspName,
  createdAt: e.createdAt.toISOString(),
});

@Injectable()
export class AddressBookService {
  constructor(
    private readonly db: PrismaService,
    private readonly withdrawals: WithdrawalsService,
  ) {}

  async list(accountId: number): Promise<AddressEntryView[]> {
    await this.account(accountId);
    const rows = await this.db.withdrawalAddress.findMany({
      where: { accountId, removedAt: null },
      orderBy: { id: 'asc' },
    });
    return rows.map(view);
  }

  async add(
    accountId: number,
    input: AddressEntryInput,
  ): Promise<AddressEntryView> {
    await this.account(accountId);
    const address = input.address.toLowerCase();
    if (input.walletType === 'vasp' && !input.vaspName)
      throw new BadRequestException('vaspName is required for a VASP wallet');
    if (await this.withdrawals.isInternal(this.db, address))
      throw new BadRequestException(`${address} is an address of this service`);
    try {
      return view(
        await this.db.withdrawalAddress.create({
          data: {
            accountId,
            address,
            label: input.label,
            beneficiaryName: input.beneficiaryName ?? null,
            walletType: input.walletType ?? null,
            vaspName: input.walletType === 'vasp' ? input.vaspName : null,
          },
        }),
      );
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )
        throw new ConflictException(
          `${address} is already in the address book`,
        );
      throw err;
    }
  }

  // Removing keeps the row (withdrawals point at the address) and stops further use.
  async remove(accountId: number, id: number): Promise<void> {
    const moved = await this.db.withdrawalAddress.updateMany({
      where: { id, accountId, removedAt: null },
      data: { removedAt: new Date() },
    });
    if (moved.count === 0)
      throw new NotFoundException(`address ${id} not found`);
  }

  private async account(id: number): Promise<void> {
    if (!(await this.db.account.findUnique({ where: { id } })))
      throw new NotFoundException(`account ${id} not found`);
  }
}
