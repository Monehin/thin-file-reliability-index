import { vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { createBankingClient } from '../src/sync/bankingClient.js';

export const range = { from: '2025-09-01', to: '2027-06-30' };
export const dictionary = { categories: [
  { code: 'a', group: 'income' }, { code: 'b', group: 'essential' },
] };
export const accounts = { accounts: ['one', 'two'].map(id => ({
  id, user_id: 'alice', currency: 'EUR', type: 'checking',
})) };
export const pay = {
  id: 'pay', account_id: 'one', date: '2026-02-20', amount: 125.25,
  type: 'credit', currency: 'EUR', merchant_category_code: 'a',
};
export const rent = {
  ...pay, id: 'rent', account_id: 'two', date: '2025-09-01',
  type: 'debit', amount: -100.20, merchant_category_code: 'b',
};

export function page(transactions: unknown[], next_cursor: string | null = null) {
  return { transactions, next_cursor };
}

export function setup() {
  const mock = vi.fn<typeof fetch>();
  const client = createBankingClient({
    baseUrl: 'https://bank.test/', apiKey: 'secret', timeoutMs: 5000,
  }, mock);
  const api = request(createApp(client));
  function queue(...responses: unknown[]) {
    for (const body of responses) {
      mock.mockResolvedValueOnce(body instanceof Response ? body : Response.json(body));
    }
  }
  function begin() {
    queue({ data_range: range }, accounts, dictionary);
  }
  const sync = () => api.post('/api/users/alice/sync');
  const get = (date = '2026-02-20') => api.get('/api/users/alice/reliability').query({ as_of: date });
  return { mock, api, queue, begin, sync, get };
}
