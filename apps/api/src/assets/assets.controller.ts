import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe.js';
import { AssetsService, type AssetView } from './assets.service.js';

const registerSchema = z.object({
  contract: z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'an address'),
  // In the token's smallest unit; balances below it stay on the deposit address.
  sweepMin: z
    .string()
    .regex(/^\d{1,78}$/, 'a whole number')
    .optional(),
});

const priceSchema = z.object({
  krw: z
    .string()
    .regex(/^[1-9]\d{0,17}$/, 'won per whole unit, a positive whole number'),
});

@Controller('v1/assets')
export class AssetsController {
  constructor(private readonly assets: AssetsService) {}

  @Get()
  async list(): Promise<{ assets: AssetView[] }> {
    return { assets: await this.assets.list() };
  }

  @Post()
  async register(
    @Body(new ZodPipe(registerSchema)) body: z.infer<typeof registerSchema>,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AssetView> {
    const { asset, created } = await this.assets.register(
      body.contract,
      BigInt(body.sweepMin ?? '0'),
    );
    res.status(created ? 201 : 200);
    return asset;
  }

  @Put(':id/price')
  setPrice(
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodPipe(priceSchema)) body: z.infer<typeof priceSchema>,
  ): Promise<AssetView> {
    return this.assets.setPrice(id, BigInt(body.krw));
  }
}
