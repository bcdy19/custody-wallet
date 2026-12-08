import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { PrismaService } from '../db/prisma.service.js';

// A database row that names the one instance allowed to run a singleton worker. Works with a pooled
// connection, unlike a session advisory lock.
@Injectable()
export class LeaseService {
  readonly owner = `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;

  constructor(private readonly db: PrismaService) {}

  async acquire(name: string, ttlMs: number): Promise<boolean> {
    const rows = await this.db.$queryRaw<{ owner: string }[]>`
      INSERT INTO worker_leases (name, owner, expires_at)
      VALUES (${name}, ${this.owner}, now() + make_interval(secs => ${ttlMs / 1000}))
      ON CONFLICT (name) DO UPDATE SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
        WHERE worker_leases.owner = EXCLUDED.owner OR worker_leases.expires_at < now()
      RETURNING owner`;
    return rows.length === 1;
  }
}
