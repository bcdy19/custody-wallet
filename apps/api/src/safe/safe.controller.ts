import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import type { Hex } from 'viem';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe.js';
import {
  SafeService,
  safeTxView,
  type SafeInfo,
  type SafeTxView,
} from './safe.service.js';

const signatureSchema = z.object({
  signature: z.string().regex(/^0x[0-9a-fA-F]{130}$/, '65 bytes as hex'),
});

@Controller('v1/safe')
export class SafeController {
  constructor(private readonly safe: SafeService) {}

  @Get()
  async info(): Promise<SafeInfo & { queue: SafeTxView[] }> {
    const [info, queue] = await Promise.all([
      this.safe.info(),
      this.safe.queue(),
    ]);
    return { ...info, queue };
  }

  // The transaction and the EIP-712 typed data an owner signs for it.
  @Get('txs/:id')
  async get(@Param('id', ParseIntPipe) id: number) {
    const t = await this.safe.get(id);
    return { ...safeTxView(t), typedData: this.safe.typedData(t) };
  }

  @Post('txs/:id/signatures')
  sign(
    @Param('id', ParseIntPipe) id: number,
    @Body(new ZodPipe(signatureSchema)) body: z.infer<typeof signatureSchema>,
  ): Promise<SafeTxView> {
    return this.safe.addSignature(id, body.signature as Hex);
  }
}
