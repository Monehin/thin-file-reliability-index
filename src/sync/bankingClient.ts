import type { z } from 'zod';
import * as bankData from './bankData.js';
import { AppError, invalidResponse } from '../shared/errors.js';
import type { BankingSource } from './sync.js';
import type { DateRange } from '../shared/types.js';

interface Config {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
}

export function createBankingClient(config: Config, fetcher = fetch): BankingSource {
  const base = config.baseUrl.replace(/\/+$/, '');

  async function get<T>(path: string, schema: z.ZodType<T>, options?: { userLookup: boolean }): Promise<T> {
    let data: unknown;
    try {
      const response = await fetcher(base + path, {
        headers: { Authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(config.timeoutMs),
      });
      if (response.status === 404 && options?.userLookup) {
        throw new AppError(404, 'USER_NOT_FOUND', 'The bank could not find this user.');
      }
      if (response.status === 429) {
        throw new AppError(503, 'BANKING_API_UNAVAILABLE', 'The bank is rate limiting requests.');
      }
      if (!response.ok) {
        throw new AppError(502, 'BANKING_API_ERROR', 'The bank could not complete the request.');
      }
      data = await response.json();
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (error instanceof Error && error.name === 'TimeoutError') {
        throw new AppError(504, 'BANKING_API_TIMEOUT', 'The bank did not respond in time.');
      }
      if (error instanceof SyntaxError) throw invalidResponse();
      throw new AppError(502, 'BANKING_API_ERROR', 'The bank could not be reached.');
    }
    const result = schema.safeParse(data);
    if (!result.success) throw invalidResponse();
    return result.data;
  }

  async function* transactions(accountId: string, range: DateRange) {
    const path = `/accounts/${encodeURIComponent(accountId)}/transactions`;
    const query = new URLSearchParams(range);
    const seen = new Set<string>();
    while (true) {
      const { transactions, next_cursor } = await get(`${path}?${query}`, bankData.page);
      for (const row of transactions) yield bankData.transactionFor(accountId, range, row);
      if (next_cursor === null) return;
      if (seen.has(next_cursor)) {
        throw new AppError(502, 'INVALID_PAGINATION', 'The bank repeated a pagination cursor.');
      }
      seen.add(next_cursor);
      query.set('cursor', next_cursor);
    }
  }

  return {
    range: async () => (await get('/', bankData.discovery)).data_range,
    async accounts(userId) {
      const path = `/users/${encodeURIComponent(userId)}/accounts`;
      return bankData.accountsFor(userId, await get(path, bankData.accounts, { userLookup: true }));
    },
    async categories() {
      return bankData.categoryMap(await get('/dictionaries/merchant-categories', bankData.dictionary));
    },
    transactions,
  };
}
