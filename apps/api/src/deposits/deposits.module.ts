import { Module } from '@nestjs/common';
import { DepositsController } from './deposits.controller.js';
import { DepositsService } from './deposits.service.js';
import { DepositsWorker } from './deposits.worker.js';
import { ScannerService } from './scanner.service.js';

@Module({
  controllers: [DepositsController],
  providers: [ScannerService, DepositsWorker, DepositsService],
  exports: [ScannerService],
})
export class DepositsModule {}
