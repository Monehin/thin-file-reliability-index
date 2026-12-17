export type DateRange = { from: string; to: string };

export const groups = [
  'essential', 'discretionary', 'high_risk', 'savings', 'cash', 'income', 'fees',
] as const;
export type Group = typeof groups[number];
export type Categories = ReadonlyMap<string, Group>;

export interface Transaction {
  date: string;
  type: 'debit' | 'credit';
  cents: number;
  // Present only on the side selected for measuring savings. Deposits are positive.
  savingsCents?: number;
  code: string;
}

export interface Snapshot {
  coverage: DateRange;
  categories: Categories;
  transactions: ReadonlyMap<string, Transaction>;
}
