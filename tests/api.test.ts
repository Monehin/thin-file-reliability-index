import { expect, it } from 'vitest';
import { accounts, page, range, rent, setup } from './fixtures.js';

it('rejects invalid IDs and malformed paths before calling the bank', async () => {
  const { api, mock } = setup();
  for (const id of ['%2E%2E', 'a%2Fb', 'bad%20id']) {
    const response = await api.post(`/api/users/${id}/sync`).expect(400);
    expect(response.body.error.code).toBe('INVALID_USER_ID');
  }
  await api.get('/api/users/a%2Fb/reliability?as_of=2026-02-20').expect(400);
  const malformed = await api.get('/api/users/%E0%A4%A/reliability').expect(400);
  expect(malformed.body.error.code).toBe('INVALID_PATH');
  expect(mock).not.toHaveBeenCalled();
});

it('validates a single date before checking local state and isolates users', async () => {
  const { get, api, mock, begin, queue, sync } = setup();
  for (const query of ['', '?as_of=2026-02-29', '?as_of=2026-02-20&as_of=2026-02-20']) {
    const response = await api.get('/api/users/alice/reliability' + query).expect(400);
    expect(response.body.error.code).toBe('INVALID_AS_OF');
  }
  expect((await get().expect(409)).body.error.code).toBe('USER_NOT_SYNCED');
  expect(mock).not.toHaveBeenCalled();
  begin();
  queue(page([]), page([]));
  await sync().expect(200);
  await api.get('/api/users/bob/reliability?as_of=2026-02-20').expect(409);
});

it('uses completed request coverage, including both boundaries and empty windows', async () => {
  const { get, mock, begin, queue, sync } = setup();
  begin();
  queue(page([]), page([]));
  await sync().expect(200);
  mock.mockClear();
  const first = await get('2026-02-01').expect(200).expect('Cache-Control', 'no-store');
  expect(first.body).toMatchObject({
    user_id: 'alice', from: range.from, as_of: '2026-02-01', currency: 'EUR',
    reliability_index: 0, score_band: 'LOW', evidence_status: 'NO_ACTIVITY',
  });
  expect(first.body.drivers[0]).toBe('No transactions were observed in the scoring window.');
  await get(range.to).expect(200);
  for (const date of ['2026-01-31', '2027-07-01']) {
    expect((await get(date).expect(422)).body.error.code).toBe('INSUFFICIENT_COVERAGE');
  }
  expect(mock).not.toHaveBeenCalled();
});

it('distinguishes two zero scores by activity in the requested window', async () => {
  const { get, mock, begin, queue, sync } = setup();
  begin();
  queue(page([]), page([rent]));
  await sync().expect(200);
  mock.mockClear();
  const active = await get().expect(200);
  const empty = await get('2026-03-01').expect(200);
  expect(active.body).toMatchObject({
    reliability_index: 0, score_band: 'LOW', evidence_status: 'ACTIVITY_OBSERVED',
  });
  expect(empty.body).toMatchObject({
    reliability_index: 0, score_band: 'LOW', evidence_status: 'NO_ACTIVITY',
    metrics: { negative_balance_days: 152 },
  });
  expect(empty.body.drivers).toContainEqual(expect.stringContaining('starting from €0 on 2025-09-01'));
  expect(mock).not.toHaveBeenCalled();
});

it('distinguishes an unknown user from a broken dictionary', async () => {
  const { queue, sync } = setup();
  queue({ data_range: range }, new Response(null, { status: 404 }));
  expect((await sync().expect(404)).body.error.code).toBe('USER_NOT_FOUND');
  queue({ data_range: range }, accounts, { categories: [{ code: 'a', group: 'income' }] });
  expect((await sync().expect(502)).body.error.code).toBe('INVALID_CATEGORY_DICTIONARY');
});

it('distinguishes timeouts from rate limits and hides upstream authentication errors', async () => {
  const { mock, queue, sync } = setup();
  mock.mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError'));
  expect((await sync().expect(504)).body.error.code).toBe('BANKING_API_TIMEOUT');
  queue(new Response(null, { status: 429 }), new Response('secret', { status: 401 }));
  await sync().expect(503);
  expect((await sync().expect(502)).text).not.toContain('secret');
});
