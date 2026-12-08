import {
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { Loop } from '../workers/loop.js';
import { SweeperService } from './sweeper.service.js';

@Injectable()
export class SweepsWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private loop?: Loop;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly sweeper: SweeperService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('WORKERS', { infer: true })) return;
    this.loop = new Loop(
      'sweep',
      this.config.get('SWEEP_INTERVAL_MS', { infer: true }),
      () => this.sweeper.tick(),
    );
    this.loop.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.loop?.stop();
  }
}
