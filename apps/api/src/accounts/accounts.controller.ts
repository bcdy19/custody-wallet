import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  AccountsService,
  type AccountView,
  type BalanceView,
} from './accounts.service.js';

const createSchema = z.object({
  externalId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,64}$/, '1-64 letters, digits, _ or -'),
});

@Controller('v1/accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  // 201 for a new account, 200 when externalId already has one.
  @Post()
  async create(
    @Body(new ZodPipe(createSchema)) body: z.infer<typeof createSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AccountView> {
    const { account, created } = await this.accounts.create(body.externalId);
    res.status(created ? 201 : 200);
    return account;
  }

  @Get()
  async list(): Promise<{ accounts: AccountView[] }> {
    return { accounts: await this.accounts.list() };
  }

  @Get(':id/balances')
  async balances(
    @Param('id', ParseIntPipe) id: number,
  ): Promise<{ balances: BalanceView[] }> {
    return { balances: await this.accounts.balances(id) };
  }

  @Get(':id')
  get(@Param('id', ParseIntPipe) id: number): Promise<AccountView> {
    return this.accounts.get(id);
  }
}
