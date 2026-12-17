import type { DateRange } from '../shared/types.js';

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

// Validated YYYY-MM-DD strings sort in calendar order.
export function isDateInRange(date: string, { from, to }: DateRange) {
  return from <= date && date <= to;
}

export function* calendarDays({ from, to }: DateRange) {
  const day = new Date(from);
  const end = Date.parse(to);
  while (day.getTime() <= end) {
    yield day.toISOString().slice(0, 10);
    day.setUTCDate(day.getUTCDate() + 1);
  }
}
