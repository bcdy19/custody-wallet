import { decide, evaluate, krwValue, type PolicyInput } from './policy.js';

const now = new Date('2026-12-07T00:00:00Z');
const base: PolicyInput = {
  policy: {
    perTxLimitKrw: 10_000_000n,
    dailyLimitKrw: 30_000_000n,
    travelRuleKrw: 1_000_000n,
    cooldownSec: 86_400,
    structuringWindowSec: 86_400,
    structuringCount: 3,
  },
  now,
  asset: { symbol: 'ETH', decimals: 2 },
  amount: 100n,
  available: 1_000n,
  krwValue: 500_000n,
  internal: false,
  entry: {
    createdAt: new Date(now.getTime() - 2 * 86_400_000),
    beneficiaryName: null,
    walletType: null,
    vaspName: null,
  },
  sanctioned: false,
  usedTodayKrw: 0n,
  recentUnderThresholdKrw: [],
};
const run = (over: Partial<PolicyInput>) => evaluate({ ...base, ...over });
const outcome = (over: Partial<PolicyInput>, rule: string) =>
  run(over).find((c) => c.rule === rule)?.outcome;

describe('withdrawal policy', () => {
  it('queues a withdrawal that passes every rule', () => {
    const checks = run({});
    expect(checks.map((c) => c.outcome)).toEqual(Array(10).fill('pass'));
    expect(decide(checks)).toBe('queued');
  });

  it('shows the balance in whole units', () => {
    expect(run({}).find((c) => c.rule === 'balance')?.detail).toBe(
      '1 of 10 ETH available',
    );
  });

  it('rounds the won value up', () => {
    expect(krwValue(1n, 18, 5_000_000n)).toBe(1n);
    expect(krwValue(10n ** 18n, 18, 5_000_000n)).toBe(5_000_000n);
    expect(krwValue(1_500_000n, 6, 1_400n)).toBe(2_100n);
  });

  it('rejects on balance, internal, address book, cooldown and sanctions', () => {
    expect(outcome({ amount: 1_001n }, 'balance')).toBe('fail');
    expect(outcome({ internal: true }, 'internal')).toBe('fail');
    expect(outcome({ entry: null }, 'address_book')).toBe('fail');
    expect(outcome({ entry: null }, 'cooldown')).toBe('skip');
    expect(
      outcome(
        {
          entry: {
            ...base.entry!,
            createdAt: new Date(now.getTime() - 60_000),
          },
        },
        'cooldown',
      ),
    ).toBe('fail');
    expect(outcome({ sanctioned: true }, 'sanctions')).toBe('fail');
    expect(decide(run({ sanctioned: true }))).toBe('rejected');
  });

  it('rejects without a price and skips the won rules', () => {
    const checks = run({ krwValue: null });
    expect(decide(checks)).toBe('rejected');
    expect(
      checks.filter((c) => c.outcome === 'skip').map((c) => c.rule),
    ).toEqual(['per_tx_limit', 'daily_limit', 'travel_rule', 'structuring']);
  });

  it('applies the per-transaction and rolling daily limits', () => {
    expect(outcome({ krwValue: 10_000_000n }, 'per_tx_limit')).toBe('pass');
    expect(outcome({ krwValue: 10_000_001n }, 'per_tx_limit')).toBe('fail');
    expect(outcome({ usedTodayKrw: 29_500_000n }, 'daily_limit')).toBe('pass');
    expect(outcome({ usedTodayKrw: 29_500_001n }, 'daily_limit')).toBe('fail');
  });

  it('needs beneficiary information at or above the Travel Rule threshold', () => {
    expect(outcome({ krwValue: 999_999n }, 'travel_rule')).toBe('pass');
    expect(outcome({ krwValue: 1_000_000n }, 'travel_rule')).toBe('fail');
    const named = {
      ...base.entry!,
      beneficiaryName: 'Kim',
      walletType: 'self_hosted' as const,
    };
    expect(outcome({ krwValue: 1_000_000n, entry: named }, 'travel_rule')).toBe(
      'pass',
    );
  });

  it('flags withdrawals split under the threshold for review', () => {
    // Two earlier ones under 1,000,000 won, and a third that brings the total to the threshold.
    const split = {
      krwValue: 400_000n,
      recentUnderThresholdKrw: [300_000n, 300_000n],
    };
    expect(outcome(split, 'structuring')).toBe('flag');
    expect(decide(run(split))).toBe('review');
    expect(outcome({ ...split, krwValue: 399_999n }, 'structuring')).toBe(
      'pass',
    );
    expect(
      outcome(
        { krwValue: 900_000n, recentUnderThresholdKrw: [900_000n] },
        'structuring',
      ),
    ).toBe('pass');
    // A fail still wins over a flag.
    expect(decide(run({ ...split, sanctioned: true }))).toBe('rejected');
  });
});
