import { Module } from '@nestjs/common';
import { ExecutorService } from '../safe/executor.service.js';
import { ExecutorWorker } from '../safe/executor.worker.js';
import { SafeController } from '../safe/safe.controller.js';
import { SafeService } from '../safe/safe.service.js';
import { AddressBookService } from './address-book.service.js';
import { PolicyService } from './policy.service.js';
import { SanctionsService } from './sanctions.service.js';
import {
  AddressBookController,
  PolicyController,
  SanctionsController,
  WithdrawalsController,
} from './withdrawals.controller.js';
import { WithdrawalsService } from './withdrawals.service.js';

// Withdrawal policy, the treasury Safe's queue, and its executor.
@Module({
  controllers: [
    WithdrawalsController,
    AddressBookController,
    PolicyController,
    SanctionsController,
    SafeController,
  ],
  providers: [
    WithdrawalsService,
    AddressBookService,
    PolicyService,
    SanctionsService,
    SafeService,
    ExecutorService,
    ExecutorWorker,
  ],
  exports: [ExecutorService, SafeService],
})
export class WithdrawalsModule {}
