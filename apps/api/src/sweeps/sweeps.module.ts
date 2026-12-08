import { Module } from '@nestjs/common';
import { SweeperService } from './sweeper.service.js';
import { SweepsController } from './sweeps.controller.js';
import { SweepsWorker } from './sweeps.worker.js';

@Module({
  controllers: [SweepsController],
  providers: [SweeperService, SweepsWorker],
  exports: [SweeperService],
})
export class SweepsModule {}
