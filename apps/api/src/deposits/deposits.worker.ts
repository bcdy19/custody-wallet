import {
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { Loop } from '../workers/loop.js';
import { ScannerService } from './scanner.service.js';

@Injectable()
export class DepositsWorker implements OnApplicationBootstrap, OnModuleDestroy {
  private loop?: Loop;

  constructor(
    private readonly config: ConfigService<Env, true>,
    private readonly scanner: ScannerService,
  ) {}

  onApplicationBootstrap(): void {
    if (!this.config.get('WORKERS', { infer: true })) return;
    this.loop = new Loop(
      'deposit scan',
      this.config.get('SCAN_INTERVAL_MS', { infer: true }),
      // A full batch means the scanner is behind the head: read the next one without waiting.
      async () =>
        (await this.scanner.tick()).scanned === Number(this.scanner.batch),
    );
    this.loop.start();
  }

  async onModuleDestroy(): Promise<void> {
    await this.loop?.stop();
  }
}
