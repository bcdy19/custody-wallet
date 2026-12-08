import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { address, note, positiveUint, uint } from '../common/schemas.js';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  AddressBookService,
  type AddressEntryView,
} from './address-book.service.js';
import { PolicyService, type PolicyView } from './policy.service.js';
import { sdnEvmAddresses } from './sanctions.js';
import { SanctionsService, type SanctionView } from './sanctions.service.js';
import {
  WithdrawalsService,
  type WithdrawalView,
} from './withdrawals.service.js';

const requestSchema = z.object({
  accountId: z.number().int().positive(),
  requestId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, '1-64 letters, digits, _ or -'),
  assetId: z.number().int().positive(),
  to: address,
  amount: positiveUint,
});

@Controller('v1/withdrawals')
export class WithdrawalsController {
  constructor(private readonly withdrawals: WithdrawalsService) {}

  // 201 with the policy result, including a rejection; 200 when requestId was seen before.
  @Post()
  async request(
    @Body(new ZodPipe(requestSchema)) body: z.infer<typeof requestSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<WithdrawalView> {
    const { withdrawal, created } = await this.withdrawals.request({
      ...body,
      amount: BigInt(body.amount),
    });
    res.status(created ? 201 : 200);
    return withdrawal;
  }

  @Get()
  async list(
    @Query('accountId') accountId?: string,
  ): Promise<{ withdrawals: WithdrawalView[] }> {
    const id = accountId ? Number(accountId) : undefined;
    return {
      withdrawals: await this.withdrawals.list(
        Number.isInteger(id) ? id : undefined,
      ),
    };
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number): Promise<WithdrawalView> {
    return this.withdrawals.get(id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  approve(
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodPipe(note)) body: z.infer<typeof note>,
  ): Promise<WithdrawalView> {
    return this.withdrawals.approve(id, body.note);
  }

  @Post(':id/reject')
  @HttpCode(200)
  reject(
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodPipe(note)) body: z.infer<typeof note>,
  ): Promise<WithdrawalView> {
    return this.withdrawals.reject(id, body.note);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  cancel(
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodPipe(note)) body: z.infer<typeof note>,
  ): Promise<WithdrawalView> {
    return this.withdrawals.cancel(id, body.note);
  }
}

const entrySchema = z.object({
  address,
  label: z.string().trim().min(1).max(64),
  beneficiaryName: z.string().trim().min(1).max(128).optional(),
  walletType: z.enum(['vasp', 'self_hosted']).optional(),
  vaspName: z.string().trim().min(1).max(128).optional(),
});

@Controller('v1/accounts/:accountId/addresses')
export class AddressBookController {
  constructor(private readonly book: AddressBookService) {}

  @Get()
  async list(
    @Param('accountId', ParseIntPipe) accountId: number,
  ): Promise<{ addresses: AddressEntryView[] }> {
    return { addresses: await this.book.list(accountId) };
  }

  @Post()
  add(
    @Param('accountId', ParseIntPipe) accountId: number,
    @Body(new ZodPipe(entrySchema)) body: z.infer<typeof entrySchema>,
  ): Promise<AddressEntryView> {
    return this.book.add(accountId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @Param('accountId', ParseIntPipe) accountId: number,
    @Param('id', ParseIntPipe) id: number,
  ): Promise<void> {
    return this.book.remove(accountId, id);
  }
}

const krw = uint.refine(
  (v) => BigInt(v) > 0n && BigInt(v) < 2n ** 63n,
  'between 1 and 2^63-1',
);
const policySchema = z
  .object({
    perTxLimitKrw: krw,
    dailyLimitKrw: krw,
    travelRuleKrw: krw,
    cooldownSec: z.number().int().min(0),
    structuringWindowSec: z.number().int().positive(),
    structuringCount: z.number().int().min(2),
  })
  .partial();

@Controller('v1/policy')
export class PolicyController {
  constructor(private readonly policy: PolicyService) {}

  @Get()
  get(): Promise<PolicyView> {
    return this.policy.get();
  }

  @Put()
  update(
    @Body(new ZodPipe(policySchema)) body: z.infer<typeof policySchema>,
  ): Promise<PolicyView> {
    const big = (v?: string) => (v === undefined ? undefined : BigInt(v));
    return this.policy.update({
      ...body,
      perTxLimitKrw: big(body.perTxLimitKrw),
      dailyLimitKrw: big(body.dailyLimitKrw),
      travelRuleKrw: big(body.travelRuleKrw),
    });
  }
}

// Either addresses, or the text of sdn.csv to take them from.
const sanctionsSchema = z
  .object({
    source: z.string().trim().min(1).max(64),
    addresses: z.array(address).max(10_000).optional(),
    sdnCsv: z.string().max(50_000_000).optional(),
  })
  .refine((b) => !!b.addresses !== !!b.sdnCsv, 'addresses or sdnCsv');

@Controller('v1/sanctions')
export class SanctionsController {
  constructor(private readonly sanctions: SanctionsService) {}

  @Get()
  async list(): Promise<{ addresses: SanctionView[] }> {
    return { addresses: await this.sanctions.list() };
  }

  @Post()
  add(
    @Body(new ZodPipe(sanctionsSchema)) body: z.infer<typeof sanctionsSchema>,
  ): Promise<{ added: number }> {
    const list = body.addresses ?? sdnEvmAddresses(body.sdnCsv!);
    return this.sanctions.add(list, body.source);
  }

  @Delete(':address')
  @HttpCode(204)
  remove(@Param('address') a: string): Promise<void> {
    return this.sanctions.remove(a);
  }
}
