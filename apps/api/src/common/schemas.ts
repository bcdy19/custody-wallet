import { z } from 'zod';

export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, 'an address');
// A non-negative integer as a string, for amounts in the smallest unit and won values.
export const uint = z.string().regex(/^\d{1,78}$/, 'a whole number');
export const positiveUint = uint.refine(
  (v) => BigInt(v) > 0n,
  'greater than 0',
);
export const note = z.object({ note: z.string().trim().min(1).max(500) });
