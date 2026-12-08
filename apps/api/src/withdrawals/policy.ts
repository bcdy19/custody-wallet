import { formatUnits } from 'viem';

// Withdrawal policy as a pure function of what the service knows at request time. Every rule runs,
// so the record shows all of them; any fail rejects the request, and a flag sends it to review.

export type Rule =
  | 'price'
  | 'balance'
  | 'internal'
  | 'address_book'
  | 'cooldown'
  | 'sanctions'
  | 'per_tx_limit'
  | 'daily_limit'
  | 'travel_rule'
  | 'structuring';

export type Outcome = 'pass' | 'fail' | 'flag' | 'skip';

export interface Check {
  rule: Rule;
  outcome: Outcome;
  detail: string;
}

export interface PolicyLimits {
  perTxLimitKrw: bigint;
  dailyLimitKrw: bigint;
  travelRuleKrw: bigint;
  cooldownSec: number;
  structuringWindowSec: number;
  structuringCount: number;
}

export interface BookEntry {
  createdAt: Date;
  beneficiaryName: string | null;
  walletType: 'vasp' | 'self_hosted' | null;
  vaspName: string | null;
}

export interface PolicyInput {
  policy: PolicyLimits;
  now: Date;
  asset: { symbol: string; decimals: number };
  amount: bigint;
  available: bigint;
  // Won value of the amount; null when the asset has no price.
  krwValue: bigint | null;
  // The destination is one of the service's own addresses.
  internal: boolean;
  entry: BookEntry | null;
  sanctioned: boolean;
  // Won value of the account's other live withdrawals in the last 24 hours.
  usedTodayKrw: bigint;
  // Won values of the account's other live withdrawals under the Travel Rule threshold, inside the
  // structuring window.
  recentUnderThresholdKrw: bigint[];
}

export type Decision = 'rejected' | 'review' | 'queued';

// Won value, rounded up so a limit is never passed by rounding.
export function krwValue(
  amount: bigint,
  decimals: number,
  krwPerUnit: bigint,
): bigint {
  const unit = 10n ** BigInt(decimals);
  return (amount * krwPerUnit + unit - 1n) / unit;
}

const won = (v: bigint) => `${v.toLocaleString('en-US')} KRW`;

export function evaluate(i: PolicyInput): Check[] {
  const p = i.policy;
  const checks: Check[] = [];
  const add = (rule: Rule, outcome: Outcome, detail: string) =>
    checks.push({ rule, outcome, detail });

  add(
    'price',
    i.krwValue === null ? 'fail' : 'pass',
    i.krwValue === null ? 'asset has no KRW price' : won(i.krwValue),
  );
  const units = (v: bigint) => formatUnits(v, i.asset.decimals);
  add(
    'balance',
    i.amount <= i.available ? 'pass' : 'fail',
    `${units(i.amount)} of ${units(i.available)} ${i.asset.symbol} available`,
  );
  add(
    'internal',
    i.internal ? 'fail' : 'pass',
    i.internal ? 'destination is a service address' : 'external address',
  );
  add(
    'address_book',
    i.entry ? 'pass' : 'fail',
    i.entry ? 'registered' : 'not in the address book',
  );
  if (i.entry) {
    const age = Math.floor(
      (i.now.getTime() - i.entry.createdAt.getTime()) / 1000,
    );
    add(
      'cooldown',
      age >= p.cooldownSec ? 'pass' : 'fail',
      `registered ${age}s ago, usable after ${p.cooldownSec}s`,
    );
  } else {
    add('cooldown', 'skip', 'not in the address book');
  }
  add(
    'sanctions',
    i.sanctioned ? 'fail' : 'pass',
    i.sanctioned ? 'address is on the sanctions list' : 'not listed',
  );

  const v = i.krwValue;
  if (v === null) {
    for (const rule of [
      'per_tx_limit',
      'daily_limit',
      'travel_rule',
      'structuring',
    ] as const)
      add(rule, 'skip', 'no KRW value');
    return checks;
  }
  add(
    'per_tx_limit',
    v <= p.perTxLimitKrw ? 'pass' : 'fail',
    `${won(v)} of ${won(p.perTxLimitKrw)}`,
  );
  const day = i.usedTodayKrw + v;
  add(
    'daily_limit',
    day <= p.dailyLimitKrw ? 'pass' : 'fail',
    `${won(i.usedTodayKrw)} used + ${won(v)} of ${won(p.dailyLimitKrw)}`,
  );

  if (v < p.travelRuleKrw) {
    add('travel_rule', 'pass', `under ${won(p.travelRuleKrw)}`);
  } else if (!i.entry) {
    add('travel_rule', 'skip', 'not in the address book');
  } else if (!i.entry.beneficiaryName || !i.entry.walletType) {
    add('travel_rule', 'fail', 'beneficiary name and wallet type are required');
  } else {
    add(
      'travel_rule',
      'pass',
      i.entry.walletType === 'vasp'
        ? `beneficiary ${i.entry.beneficiaryName} at ${i.entry.vaspName}`
        : `beneficiary ${i.entry.beneficiaryName}, self-hosted wallet`,
    );
  }

  // Splitting one transfer into several under the Travel Rule threshold: enough of them inside the
  // window that together reach it.
  if (v >= p.travelRuleKrw) {
    add('structuring', 'pass', 'at or above the Travel Rule threshold');
  } else {
    const under = [...i.recentUnderThresholdKrw, v];
    const sum = under.reduce((a, b) => a + b, 0n);
    const hit = under.length >= p.structuringCount && sum >= p.travelRuleKrw;
    add(
      'structuring',
      hit ? 'flag' : 'pass',
      `${under.length} under-threshold withdrawals totalling ${won(sum)} in ${p.structuringWindowSec}s`,
    );
  }
  return checks;
}

export function decide(checks: Check[]): Decision {
  if (checks.some((c) => c.outcome === 'fail')) return 'rejected';
  if (checks.some((c) => c.outcome === 'flag')) return 'review';
  return 'queued';
}
