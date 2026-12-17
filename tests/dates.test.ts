import { expect, it } from 'vitest';
import { scoringWindow } from '../src/scoring/window.js';
import { calendarDays, isCalendarDate, isDateInRange } from '../src/utils/dates.js';

it('includes both boundaries and leap day when iterating and checking a date range', () => {
  const range = { from: '2028-02-28', to: '2028-03-01' };
  const days = ['2028-02-28', '2028-02-29', '2028-03-01'];
  expect([...calendarDays(range)]).toEqual(days);
  for (const day of days) expect(isDateInRange(day, range)).toBe(true);
  expect(isDateInRange('2028-02-27', range)).toBe(false);
  expect(isDateInRange('2028-03-02', range)).toBe(false);
});

it.each([
  ['2026-02-20', '2025-09-01'],
  ['2026-01-31', '2025-08-01'],
  ['2028-02-29', '2027-09-01'],
  ['2026-06-01', '2026-01-01'],
])('includes the partial month ending %s', (to, from) => {
  expect(isCalendarDate(to)).toBe(true);
  expect(scoringWindow(to)).toEqual({ from, to });
});

it.each(['2026-02-29', '2026-04-31', '2026-00-01', '2026-2-1', '2026-01-01T00:00:00Z'])(
  'rejects invalid date %s', value => expect(isCalendarDate(value)).toBe(false),
);
