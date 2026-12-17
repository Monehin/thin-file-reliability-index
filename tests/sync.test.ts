import { expect, it } from 'vitest';
import { accounts, dictionary, page, pay, range, rent, setup } from './fixtures.js';

const savingsDictionary = { categories: [...dictionary.categories, { code: 's', group: 'savings' }] };
const transfer = { ...pay, merchant_category_code: 's', type: 'debit', amount: -200 };

it('counts checking debits as savings when only checking is linked, retaining the cash-flow sign', async () => {
  const { queue, sync, get } = setup();
  queue({ data_range: range }, { accounts: [accounts.accounts[0]] }, savingsDictionary);
  const deposits = ['2025-10-28', '2025-11-28', '2026-01-28'].map(date => ({
    ...transfer, id: date, date,
  }));
  queue(page(deposits));
  await sync().expect(200);
  const result = await get().expect(200);
  expect(result.body.metrics).toMatchObject({
    positive_savings_months: 3, negative_balance_days: 116, income_regularity: 0,
  });
  expect(result.body.drivers).toContain('Positive net savings in 3 of 6 months (+13 points)');
});

it('nets checking credits against deposits when savings is unlinked', async () => {
  const { queue, sync, get } = setup();
  queue({ data_range: range }, accounts, savingsDictionary);
  queue(page([transfer, { ...transfer, id: 'back', type: 'credit', amount: 200 }]), page([]));
  await sync().expect(200);
  const result = await get().expect(200);
  expect(result.body.metrics).toMatchObject({
    positive_savings_months: 0, negative_balance_days: 0, income_regularity: 0.17,
  });
});

const deposit = { ...transfer, id: 'deposit', account_id: 'two', type: 'credit', amount: 200 };
const withdrawal = { ...deposit, id: 'withdrawal', amount: -200, type: 'debit' };

it.each([
  { scenario: 'both sides of a transfer', rows: [deposit], months: 1, negativeDays: 0 },
  { scenario: 'a subsequent withdrawal', rows: [deposit, withdrawal], months: 0, negativeDays: 1 },
  { scenario: 'an empty linked savings account', rows: [], months: 0, negativeDays: 1 },
])('uses the linked savings account for savings and both accounts for balance with $scenario', async ({
  rows, months, negativeDays,
}) => {
  const { queue, sync, get } = setup();
  const linked = [accounts.accounts[0], { ...accounts.accounts[1], type: 'savings' }];
  queue({ data_range: range }, { accounts: linked }, savingsDictionary);
  queue(page([transfer]), page(rows));
  await sync().expect(200);
  const result = await get().expect(200);
  expect(result.body.metrics.positive_savings_months).toBe(months);
  expect(result.body.metrics.negative_balance_days).toBe(negativeDays);
});

it('reads every account and page, deduplicates, and replays without changing the score', async () => {
  const { begin, queue, sync, get, mock } = setup();
  const cursor = 'a+b/c=';
  const bonus = { ...pay, id: 'bonus', amount: 25.05 };
  function provideHistory() {
    begin();
    queue(page([pay], cursor), page([], 'another'), page([pay, bonus]), page([rent]));
  }
  provideHistory();
  const first = await sync().expect(200);
  expect(first.body).toEqual({
    user_id: 'alice', synced_accounts: 2, new_transactions: 3, duplicate_transactions: 1,
    synced_from: '2025-09-01', synced_to: '2027-06-30',
  });
  const urls = mock.mock.calls.map(([url, init]) => {
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer secret');
    return new URL(String(url));
  });
  expect(urls.slice(0, 3).map(u => u.pathname)).toEqual([
    '/', '/users/alice/accounts', '/dictionaries/merchant-categories',
  ]);
  const pages = urls.slice(3);
  expect(pages.map(u => u.pathname)).toEqual([
    ...Array(3).fill('/accounts/one/transactions'), '/accounts/two/transactions',
  ]);
  expect(pages.map(u => u.searchParams.get('cursor'))).toEqual([null, cursor, 'another', null]);
  for (const url of pages) {
    expect(url.searchParams.get('from')).toBe('2025-09-01');
    expect(url.searchParams.get('to')).toBe('2027-06-30');
  }
  mock.mockClear();
  const before = await get().expect(200);
  // Only the final page of account one contains the bonus, raising coverage from 1.25× to 1.50×.
  expect(before.body.metrics.income_coverage_ratio).toBe(1.5);
  expect(before.body.points.income_coverage).toBe(19);
  expect(mock).not.toHaveBeenCalled();
  provideHistory();
  const second = await sync().expect(200);
  expect(second.body).toMatchObject({ new_transactions: 0, duplicate_transactions: 4 });
  mock.mockClear();
  expect((await get().expect(200)).body).toEqual(before.body);
  expect(mock).not.toHaveBeenCalled();
});

it('expands coverage, picks up a late posting and replays the refreshed history', async () => {
  const { begin, queue, sync, get } = setup();
  const bill = { ...rent, date: '2025-11-01' };
  queue({ data_range: { ...range, from: '2025-10-01' } }, accounts, dictionary);
  queue(page([pay]), page([bill]));
  await sync().expect(200);
  await get().expect(422);
  const before = await get('2026-03-01').expect(200);
  const late = { ...pay, id: 'late', date: '2025-12-01', amount: 25.05 };
  for (const [added, duplicates] of [[1, 2], [0, 3]]) {
    begin();
    queue(page([late, pay]), page([bill]));
    const result = await sync().expect(200);
    expect(result.body).toMatchObject({ new_transactions: added, duplicate_transactions: duplicates });
    const after = await get().expect(200);
    expect(after.body.metrics.income_coverage_ratio).toBe(1.5);
    const updated = await get('2026-03-01').expect(200);
    expect(updated.body.reliability_index).toBeGreaterThan(before.body.reliability_index);
  }
});

it('preserves a completed snapshot when the bank returns no accounts or duplicate accounts', async () => {
  const { begin, queue, sync, get } = setup();
  begin();
  queue(page([pay]), page([rent]));
  await sync().expect(200);
  const before = await get().expect(200);
  queue({ data_range: range }, { accounts: [] });
  expect((await sync().expect(422)).body.error.code).toBe('NO_ACCOUNTS');
  queue({ data_range: range }, { accounts: [...accounts.accounts, accounts.accounts[0]] });
  expect((await sync().expect(502)).body.error.code).toBe('INVALID_BANKING_RESPONSE');
  expect((await get().expect(200)).body).toEqual(before.body);
});

it.each([
  ['an invalid account path', { id: '..' }, 502, 'INVALID_BANKING_RESPONSE'],
  ['an unknown account type', { type: 'unknown' }, 502, 'INVALID_BANKING_RESPONSE'],
  ['another user’s account', { user_id: 'bob' }, 502, 'INVALID_BANKING_RESPONSE'],
  ['a non-EUR account', { currency: 'USD' }, 422, 'UNSUPPORTED_CURRENCY'],
] as const)('rejects %s before requesting transactions', async (_, change, status, code) => {
  const { queue, sync, mock, get } = setup();
  queue({ data_range: range }, { accounts: [{ ...accounts.accounts[0], ...change }] });
  expect((await sync().expect(status)).body.error.code).toBe(code);
  expect(mock).toHaveBeenCalledTimes(2);
  await get().expect(409);
});

it('rejects conflicting dictionary entries instead of silently reclassifying transactions', async () => {
  const { queue, sync, get } = setup();
  queue({ data_range: range }, accounts, {
    categories: [...dictionary.categories, { code: 'a', group: 'fees' }],
  });
  expect((await sync().expect(502)).body.error.code).toBe('INVALID_CATEGORY_DICTIONARY');
  await get().expect(409);
});

it('discards a failed first sync and preserves the last completed snapshot on a failed refresh', async () => {
  const { begin, queue, sync, get } = setup();
  function failLastPage() {
    begin();
    queue(page([{ ...pay, id: 'new', amount: 900 }]), page([rent], 'next'),
      new Response('private bank details', { status: 500 }));
  }
  failLastPage();
  const failure = await sync().expect(502);
  expect(failure.text).not.toContain('private bank details');
  await get().expect(409);
  begin();
  queue(page([pay]), page([rent]));
  await sync().expect(200);
  const before = await get().expect(200);
  failLastPage();
  await sync().expect(502);
  expect((await get().expect(200)).body).toEqual(before.body);
});

it.each([
  ['cursor cycle', [page([], 'same'), page([], 'same')], 502, 'INVALID_PAGINATION'],
  ['missing cursor', [{ transactions: [] }], 502, 'INVALID_BANKING_RESPONSE'],
  ['wrong account', [page([rent])], 502, 'INVALID_BANKING_RESPONSE'],
  ['date outside coverage', [page([{ ...pay, date: '2025-08-31' }])], 502, 'INVALID_BANKING_RESPONSE'],
  ['fractional cents', [page([{ ...pay, amount: 0.005 }])], 502, 'INVALID_BANKING_RESPONSE'],
  ['conflicting direction', [page([{ ...pay, amount: -1 }])], 502, 'INVALID_BANKING_RESPONSE'],
  ['unknown category', [page([{ ...pay, merchant_category_code: '?' }])], 502, 'INVALID_BANKING_RESPONSE'],
  ['wrong currency', [page([{ ...pay, currency: 'USD' }])], 422, 'UNSUPPORTED_CURRENCY'],
] as const)('rejects %s without publishing coverage', async (_, pages, status, code) => {
  const { begin, queue, sync, get } = setup();
  begin();
  queue(...pages);
  expect((await sync().expect(status)).body.error.code).toBe(code);
  await get().expect(409);
});
