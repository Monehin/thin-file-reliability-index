import { WINDOW_MONTHS } from './window.js';
import type { Categories, DateRange, Transaction } from '../shared/types.js';
import { calendarDays, isDateInRange } from '../utils/dates.js';

function addCents(totals: Map<string, number>, key: string, cents: number) {
  totals.set(key, (totals.get(key) ?? 0) + cents);
}

function balanceDays(window: DateRange, openingCents: number, dailyChanges: ReadonlyMap<string, number>) {
  let balance = openingCents;
  let negativeDays = 0;
  let days = 0;
  // A negative close persists through days without transactions.
  for (const day of calendarDays(window)) {
    days++;
    balance += dailyChanges.get(day) ?? 0;
    if (balance < 0) negativeDays++;
  }
  return { negativeDays, days };
}

export function summarize(
  transactions: Iterable<Transaction>,
  categories: Categories,
  window: DateRange,
) {
  const incomeMonths = new Set<string>();
  const essentialPairs = new Set<string>();
  const monthlySavings = new Map<string, number>();
  const dailyChanges = new Map<string, number>();
  let openingCents = 0;
  let income = 0;
  let essentials = 0;
  let discretionary = 0;
  let highRisk = 0;
  let fees = 0;

  for (const { date, cents, type, code, savingsCents } of transactions) {
    if (!isDateInRange(date, window)) {
      // Only the balance estimate carries forward from the start of synced history.
      if (date < window.from) openingCents += cents;
      continue;
    }
    const month = date.slice(0, 7);
    const group = categories.get(code);
    addCents(dailyChanges, date, cents);

    // Every credit counts for regularity, but only income credits fund coverage.
    if (group === 'income' || type === 'credit') incomeMonths.add(month);
    if (group === 'income' && cents > 0) income += cents;
    if (group === 'essential') essentialPairs.add(`${month}:${code}`);
    if (savingsCents !== undefined) addCents(monthlySavings, month, savingsCents);

    if (type !== 'debit') continue;
    if (group === 'fees') fees++;
    if (group === 'essential') essentials -= cents;
    if (group === 'discretionary') discretionary -= cents;
    if (group === 'high_risk') highRisk -= cents;
  }

  return {
    hasActivity: dailyChanges.size > 0,
    incomeMonths: incomeMonths.size,
    income, essentials,
    essentialPairs: essentialPairs.size,
    possiblePairs: WINDOW_MONTHS * [...categories.values()].filter(g => g === 'essential').length,
    savingsMonths: [...monthlySavings.values()].filter(net => net > 0).length,
    ...balanceDays(window, openingCents, dailyChanges),
    fees, highRisk,
    spending: essentials + discretionary + highRisk,
  };
}

export type Summary = ReturnType<typeof summarize>;
