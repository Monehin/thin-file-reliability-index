import { expect, it } from 'vitest';
import { score, scoreBand, coveragePoints } from '../src/scoring/score.js';
import type { Group, Transaction } from '../src/shared/types.js';

const window = { from: '2025-09-01', to: '2026-02-20' };
const categories = new Map<string, Group>([
  ['rent', 'essential'], ['food', 'essential'], ['salary', 'income'],
  ['save', 'savings'], ['fee', 'fees'], ['risk', 'high_risk'],
]);

function txn(date: string, code: string, cents: number): Transaction {
  return {
    date, code, cents, type: cents > 0 ? 'credit' : 'debit',
    savingsCents: code === 'save' ? cents : undefined,
  };
}

function scoreRows(rows: Transaction[], groups = categories) {
  return score({
    coverage: { from: '2025-05-01', to: '2026-02-28' },
    categories: groups,
    transactions: new Map(rows.map((row, i) => [String(i), row])),
  }, window);
}

it('counts daily closes through inactive days and ignores activity after as_of', () => {
  const rows = [
    txn('2025-09-01', 'rent', -15000),
    txn('2025-09-10', 'salary', 30000),
    txn('2025-09-10', 'food', -4000),
    txn('2025-09-10', 'food', -1000),
    txn('2025-10-01', 'save', 5000),
    txn('2025-10-01', 'save', -5000),
    txn('2025-11-02', 'save', 1000),
    txn('2025-12-01', 'risk', -5000),
    txn('2026-02-20', 'fee', -100),
    txn('2026-02-21', 'salary', 99999),
  ];
  const result = scoreRows(rows);
  expect(scoreRows(rows.reverse())).toEqual(result);
  expect(result.metrics).toEqual({
    income_regularity: 0.5, income_coverage_ratio: 1.5,
    essential_payments_consistency: 0.17, positive_savings_months: 1,
    negative_balance_days: 9, late_fee_events: 1, high_risk_spending_percentage: 20,
  });
  // 3 credit months, 2 of 12 essential pairs, resilience = 4 - 1 - 1 - 5.
  expect(result.points).toEqual({
    income_regularity: 13, income_coverage: 19, essential_payments_consistency: 4, resilience: -3,
  });
  expect(result.reliability_index).toBe(33);
  const contributions = result.drivers.map(driver => driver.match(/\(([+-]?\d+) points?\)$/)?.[1]);
  expect(contributions).toEqual(['+13', '+19', '+4', '+4', '-1', '-1', '-5']);
});

it('uses earlier cash flow only for the opening balance, even when rent precedes payday', () => {
  const rows = [txn(window.from, 'rent', -15000), txn('2025-09-25', 'salary', 30000)];
  const withoutHistory = scoreRows(rows);
  expect(withoutHistory.metrics.negative_balance_days).toBe(24);

  // The earlier months leave exactly enough to cover rent on day one.
  const history = [
    txn('2025-08-31', 'fee', -1000), txn('2025-05-01', 'salary', 15000),
    txn('2025-07-01', 'food', -4000), txn('2025-06-01', 'save', 5000),
  ];
  const result = scoreRows([...rows, ...history]);
  expect(result.metrics).toEqual({ ...withoutHistory.metrics, negative_balance_days: 0 });
  expect(result.points).toEqual({ ...withoutHistory.points, resilience: 0 });
  expect(result.reliability_index).toBe(withoutHistory.reliability_index + 1);
});

it('carries a deficit across an empty window without treating it as activity', () => {
  const rows = [txn('2025-08-31', 'fee', -1), txn('2026-02-21', 'salary', 10000)];
  const result = scoreRows(rows);
  expect(result.metrics.negative_balance_days).toBe(173);
  expect(result.metrics.late_fee_events).toBe(0);
  expect(result.points.resilience).toBe(-10);
  expect(result.reliability_index).toBe(0);
  expect(result.evidence_status).toBe('NO_ACTIVITY');
  expect(result.drivers[0]).toContain('No transactions');
});

it('counts refunds for presence, uses the entire dictionary and ignores refunded amounts for expenses', () => {
  const groups = new Map(categories).set('new', 'essential');
  const result = scoreRows([txn('2025-09-10', 'food', 200)], groups);
  expect(result.metrics.essential_payments_consistency).toBe(0.06);
  expect(result.metrics.income_coverage_ratio).toBeNull();
  expect(result.metrics.high_risk_spending_percentage).toBeNull();
});

it('caps penalties and explains a clamped score', () => {
  const rows = Array.from({ length: 8 }, () => txn(window.from, 'fee', -100));
  const result = scoreRows(rows);
  expect(result.points.resilience).toBe(-15);
  expect(result.metrics.late_fee_events).toBe(8);
  expect(result.reliability_index).toBe(0);
  expect(result.drivers.at(-1)).toContain('-15');
});

it('rounds exact half ties consistently for both display metrics and drivers', () => {
  const rows = [
    txn(window.from, 'rent', -20000), txn(window.from, 'salary', 20100),
  ];
  const result = scoreRows(rows);
  expect(result.metrics.income_coverage_ratio).toBe(1.01);
  expect(result.drivers[1]).toContain('1.01');
  const risky = scoreRows([txn(window.from, 'risk', -201), txn(window.from, 'rent', -19799)]);
  expect(risky.metrics.high_risk_spending_percentage).toBe(1.01);
  expect(risky.drivers[6]).toContain('1.01%');
});

it('counts an internal credit for regularity without inflating income or net savings', () => {
  const transfer = [txn(window.from, 'save', -30000), txn(window.from, 'save', 30000)];
  expect(scoreRows(transfer).evidence_status).toBe('ACTIVITY_OBSERVED');
  const rows = [...transfer, txn(window.from, 'rent', -9000), txn(window.from, 'risk', -1000)];
  const result = scoreRows(rows);
  expect(result.metrics).toMatchObject({
    income_regularity: 0.17, income_coverage_ratio: 0, positive_savings_months: 0,
    high_risk_spending_percentage: 10,
  });
  expect(result.points.resilience).toBe(-13);
});

it('scores the full ratio before rounding and nets same-day movements', () => {
  const rows = [txn(window.from, 'rent', -10000), txn(window.from, 'salary', 15626)];
  const result = scoreRows(rows);
  expect(result.metrics.income_coverage_ratio).toBe(1.56);
  expect(result.points.income_coverage).toBe(20);
  expect(result.metrics.negative_balance_days).toBe(0);
});

it('counts discretionary spending, excludes cash and rounds a half-point risk penalty up', () => {
  const groups = new Map(categories).set('fun', 'discretionary').set('atm', 'cash');
  const rows = [
    txn(window.from, 'salary', 20000), txn(window.from, 'atm', -10000),
    txn(window.from, 'fun', -9800), txn(window.from, 'risk', -200),
  ];
  const result = scoreRows(rows, groups);
  expect(result.metrics.high_risk_spending_percentage).toBe(2);
  expect(result.points.resilience).toBe(-1);
  expect(result.drivers[6]).toContain('(-1 point)');
});

it.each([[0, 0], [1, 15], [1.5626, 20], [2, 23], [2.5, 24], [4, 25]] as const)(
  'maps %sx income coverage to %s points', (ratio, points) => expect(coveragePoints(ratio)).toBe(points),
);

it.each([[0, 'LOW'], [49, 'LOW'], [50, 'MEDIUM'], [74, 'MEDIUM'], [75, 'HIGH'], [100, 'HIGH']] as const)(
  'assigns %s to %s', (value, band) => expect(scoreBand(value)).toBe(band),
);
