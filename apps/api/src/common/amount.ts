import { Prisma } from '../generated/prisma/client.js';

// Amounts are integers in the asset's smallest unit, stored as numeric(78,0).
export const dec = (v: bigint): Prisma.Decimal =>
  new Prisma.Decimal(v.toString());
export const big = (v: Prisma.Decimal): bigint => BigInt(v.toFixed(0));
