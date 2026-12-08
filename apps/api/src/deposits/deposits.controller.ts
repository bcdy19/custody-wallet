import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { ZodPipe } from '../common/zod.pipe.js';
import { DepositsService, type DepositView } from './deposits.service.js';

const listSchema = z.object({
  accountId: z.coerce.number().int().positive().optional(),
  status: z.enum(['pending', 'confirmed', 'reorged', 'reversed']).optional(),
});

@Controller('v1/deposits')
export class DepositsController {
  constructor(private readonly deposits: DepositsService) {}

  @Get()
  async list(
    @Query(new ZodPipe(listSchema)) q: z.infer<typeof listSchema>,
  ): Promise<{ deposits: DepositView[] }> {
    return { deposits: await this.deposits.list(q) };
  }
}
