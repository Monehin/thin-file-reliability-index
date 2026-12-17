import type { DateRange } from '../shared/types.js';

export const WINDOW_MONTHS = 6;

export function scoringWindow(asOf: string): DateRange {
  const start = new Date(asOf);
  start.setUTCMonth(start.getUTCMonth() - (WINDOW_MONTHS - 1), 1);
  return { from: start.toISOString().split('T')[0]!, to: asOf };
}
