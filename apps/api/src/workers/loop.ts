import { Logger } from '@nestjs/common';

// Calls fn every intervalMs, one call at a time, until stop() is awaited. When fn returns true there
// is more work waiting, and the next call starts at once.
export class Loop {
  private stopped = false;
  private wake?: () => void;
  private running?: Promise<void>;

  constructor(
    private readonly name: string,
    private readonly intervalMs: number,
    private readonly fn: () => Promise<unknown>,
    private readonly log = new Logger(name),
  ) {}

  start(): void {
    this.running = this.run();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await this.running;
  }

  private async run(): Promise<void> {
    while (!this.stopped) {
      let more = false;
      try {
        more = (await this.fn()) === true;
      } catch (err) {
        this.log.error(`${this.name} failed: ${(err as Error).message}`);
      }
      if (more) continue;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.intervalMs);
        this.wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
    }
  }
}
