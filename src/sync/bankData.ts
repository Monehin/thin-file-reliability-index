import { z } from 'zod';
import { AppError, invalidResponse } from '../shared/errors.js';
import { groups, type DateRange } from '../shared/types.js';
import { isCalendarDate, isDateInRange } from '../utils/dates.js';

const id = z.string().min(1);
const date = z.string().refine(isCalendarDate);
export const discovery = z.object({
  data_range: z.object({ from: date, to: date }).refine(r => r.from <= r.to),
});
export const accounts = z.object({
  accounts: z.array(z.object({
    id: id.refine(value => value !== '.' && value !== '..'),
    type: z.enum(['checking', 'savings']),
    user_id: id, currency: id,
  })),
});
export const dictionary = z.object({
  categories: z.array(z.object({ code: id, group: z.enum(groups) })),
});
const transaction = z.object({
  id, account_id: id, date, currency: id, merchant_category_code: id,
  type: z.enum(['credit', 'debit']),
  amount: z.number(),
}).refine(t => t.type === 'credit' ? t.amount > 0 : t.amount < 0)
  .transform(t => ({ ...t, cents: Math.round(t.amount * 100) }))
  .refine(t => Number.isSafeInteger(t.cents) && t.cents / 100 === t.amount);
export const page = z.object({ transactions: z.array(transaction), next_cursor: id.nullable() });

function requireEuro(currency: string) {
  if (currency !== 'EUR') {
    throw new AppError(422, 'UNSUPPORTED_CURRENCY', 'Only EUR accounts and transactions are supported.');
  }
}

export function accountsFor(userId: string, data: z.infer<typeof accounts>) {
  const ids = data.accounts.map(account => account.id);
  if (new Set(ids).size !== ids.length) throw invalidResponse();
  for (const account of data.accounts) {
    if (account.user_id !== userId) throw invalidResponse();
    requireEuro(account.currency);
  }
  return data.accounts.map(({ id, type }) => ({ id, type }));
}

export function categoryMap(data: z.infer<typeof dictionary>) {
  const categories = new Map(data.categories.map(c => [c.code, c.group]));
  if (categories.size !== data.categories.length || ![...categories.values()].includes('essential')) {
    throw new AppError(502, 'INVALID_CATEGORY_DICTIONARY', 'Expected unique codes and an essential category.');
  }
  return categories;
}

export function transactionFor(accountId: string, range: DateRange, row: z.infer<typeof transaction>) {
  requireEuro(row.currency);
  if (row.account_id !== accountId || !isDateInRange(row.date, range)) {
    throw invalidResponse();
  }
  return {
    id: row.id,
    transaction: { date: row.date, type: row.type, code: row.merchant_category_code, cents: row.cents },
  };
}
