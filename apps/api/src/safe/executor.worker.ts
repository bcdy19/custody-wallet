import {
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { Loop } from '../workers/loop.js';
import { ExecutorService } from './executor.service.js';

@Injectable()
export class ExecutorWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private loop?: Loop;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly executor: ExecutorService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('WORKERS', { infer: true })) return;
    this.loop = new Loop(
      'execute',
      this.config.get('EXECUTE_INTERVAL_MS', { infer: true }),
      () => this.executor.tick(),
    );
    this.loop.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.loop?.stop();
  }
}
