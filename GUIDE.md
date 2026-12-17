# Reliability Index walkthrough

Use the [README](README.md) to start the service. This guide follows the two requests, reconstructs a score, and explains how to check the behavior when data is missing. The final section describes possible production work outside the exercise.

## 1. Reproduce the example

The service binds to loopback. Set `BANKING_API_BASE_URL` and `BANKING_API_KEY` through the environment or a local `.env` file using [.env.example](.env.example) as a template. Only the server sends the bearer token. `PORT` defaults to 3000 and `BANKING_TIMEOUT_MS` defaults to 5000. Restart after changing settings.

Start a fresh process with `npm start`. In another terminal, try a read before the first sync.

```sh
user=http://127.0.0.1:3000/api/users/user_1001
curl -i "$user/reliability?as_of=2026-02-20"
curl -sS -X POST "$user/sync"
curl -sS "$user/reliability?as_of=2026-02-20"
curl -sS -X POST "$user/sync"
```

The first GET should return 409 with `USER_NOT_SYNCED`. The first POST takes no body. In the mock data used for this exercise it returned the following summary.

```json
{
  "user_id": "user_1001",
  "synced_accounts": 2,
  "new_transactions": 631,
  "duplicate_transactions": 0,
  "synced_from": "2025-09-01",
  "synced_to": "2027-06-30"
}
```

The second GET should give 70. Repeating the POST against unchanged data should return zero new and 631 duplicate rows. Run GET again and compare the complete JSON, including the driver order. These figures describe a particular mock dataset. A provider refresh can legitimately change them.

<details>
<summary>Verified reliability response for 2026-02-20</summary>

```json
{
  "user_id": "user_1001",
  "from": "2025-09-01",
  "as_of": "2026-02-20",
  "currency": "EUR",
  "reliability_index": 70,
  "score_band": "MEDIUM",
  "evidence_status": "ACTIVITY_OBSERVED",
  "metrics": {
    "income_regularity": 0.83,
    "income_coverage_ratio": 1.34,
    "essential_payments_consistency": 0.89,
    "positive_savings_months": 3,
    "negative_balance_days": 54,
    "late_fee_events": 1,
    "high_risk_spending_percentage": 0.22
  },
  "points": {
    "income_regularity": 21,
    "income_coverage": 18,
    "essential_payments_consistency": 22,
    "resilience": 9
  },
  "drivers": [
    "Income or credit activity in 5 of 6 months (+21 points)",
    "Income was 1.34 times essential expenses (+18 points)",
    "Essential activity in 32 of 36 category-months (+22 points)",
    "Positive net savings in 3 of 6 months (+13 points)",
    "Estimated balance below zero on 54 of 173 days, starting from €0 on 2025-09-01 (-3 points)",
    "1 late fee event (-1 point)",
    "0.22% of observed spending classified as high risk (0 points)"
  ]
}
```

</details>

### Verify the boundaries

Keep the same shell and completed sync. Each command prints the HTTP status and JSON body.

```sh
curl -i "$user/reliability?as_of=2026-02-29"
curl -i "$user/reliability?as_of=2026-01-31"
curl -i "$user/reliability?as_of=2026-02-01"
curl -i "$user/reliability?as_of=2027-06-30"
curl -i "$user/reliability?as_of=2027-07-01"
```

| Date | Expected | Reason |
|---|---|---|
| 2026-02-29 | 400 | 2026 has no leap day. |
| 2026-01-31 | 422 | The window starts on 2025-08-01, before coverage. |
| 2026-02-01 | 200 | The window starts exactly at the lower bound. |
| 2027-06-30 | 200 | The upper bound is inclusive. |
| 2027-07-01 | 422 | Even one uncovered day invalidates the window. |

The advertised range controls eligibility, including future dates in the fixture. The machine clock plays no role. In production I would cap eligibility at the earlier of the provider’s completeness date and the sync date.

Both routes validate decoded user IDs before any bank call or snapshot lookup. Invalid IDs and malformed percent encoding return 400. A missing or repeated `as_of` also returns 400 before any snapshot lookup.

## 2. Trace the data

**When is it safe to publish a sync?** After the final page of the final account passes validation. Publishing earlier could combine salary from a checking account with incomplete expenses from another account.

1. [server.ts](src/server.ts) validates configuration and passes a bank client to [app.ts](src/app.ts). Each app instance owns a fresh user-to-snapshot map.
2. [sync/bankingClient.ts](src/sync/bankingClient.ts) reads the discovery range from `GET /`, the user's accounts and the dictionary. [sync/bankData.ts](src/sync/bankData.ts) validates the responses with Zod and checks account ownership, unique IDs, checking or savings type and EUR currency. The dictionary must have unique codes and at least one essential category.
3. For each account the client requests the same inclusive range. It sends each opaque cursor through `URLSearchParams` and stops only on explicit null. Empty intermediate pages can have successors. Each account starts with a fresh cursor history. A repeated cursor fails the attempt.
4. The client checks each row against the requested account, date range and currency. It converts the amount to signed integer cents once and rejects zero, fractional cents or a sign that contradicts the direction. [sync/sync.ts](src/sync/sync.ts) checks each code against the dictionary before deduplication. The [stored transaction](src/shared/types.ts) retains signed cents, date, direction and code, keyed by ID. Selected savings entries also carry `savingsCents` for the monthly calculation.
5. Sync counts every received row and each distinct ID absent from the previous snapshot. Their difference is the duplicate count. An ID from a previous sync still belongs in the replacement. The route publishes that replacement with one map update after sync resolves.
6. On GET, [utils/dates.ts](src/utils/dates.ts) validates the calendar date. [scoring/window.ts](src/scoring/window.ts) sets the start to the first day of the month five months earlier in UTC. The route checks both coverage bounds. [scoring/metrics.ts](src/scoring/metrics.ts) collects totals and counts from local transactions, then walks the calendar to include inactive days. [scoring/score.ts](src/scoring/score.ts) assigns points and builds the response.

### Why I split the code here

I grouped the code by the two operations the service performs. `sync/` builds the snapshot and `scoring/` reads its transactions and categories. I put their common data structures in [shared/types.ts](src/shared/types.ts). Types specific to one feature stay with the code that defines them, such as the bank client's `Config` and the scoring `Summary`.

I kept calendar validation, inclusive range checks and UTC day iteration in `utils/dates.ts`. Bank validation and scoring use the same inclusive date check. The six-month window is a model decision, so I kept it in `scoring/window.ts`.

I defined `BankingSource` beside sync so the four operations it needs are visible together. If the bank changes its cursor format, I can update the client without changing duplicate counting. If the bank starts returning amounts in cents, I can change the conversion and its validation in one place. I kept the snapshot store as a map because the only operations are reading one user's snapshot and replacing it after success.

I separated measurement from scoring because each can change independently. For example, including cash in spending changes the denominator in `scoring/metrics.ts`. Changing the full-penalty threshold from 20% to 25% belongs in `scoring/score.ts`. Both the total and the explanations use the same seven signed contributions, so changing a penalty updates the displayed deduction too.

### What changes when something fails?

| Event | Sync response | What GET can read |
|---|---|---|
| No linked accounts | 422 `NO_ACCOUNTS` | Previous snapshot if present |
| Linked accounts, all pages empty | 200 | 0 LOW, `NO_ACTIVITY` and an explanation |
| First attempt fails on page two | 502 on a bank failure | Nothing, 409 |
| Refresh times out | 504 | Previous range and data only |
| Repeated cursor, duplicate account or unknown category | 502 | Previous snapshot if present |
| Refresh succeeds with a late posting | 200 | Complete replacement including the late ID |

A covered GET remains available during a refresh. Concurrent writers are outside scope. I map any 404 during account lookup to `USER_NOT_FOUND`. A misconfigured base URL could therefore look like an unknown user. A missing transaction page is an upstream failure. [shared/errors.ts](src/shared/errors.ts) returns stable codes without upstream bodies or stack traces.

**Limits of the guarantee.** The bank must provide an exhaustive account list and stable pagination. The API exposes no snapshot identifier to prove this. Silent omissions or a shrinking provider range can remove previously available history on a successful replacement. A timeout applies to each request. It cannot stop a stream of endlessly changing cursors. There is no automatic retry or total deadline. A caller can retry the entire POST after a transient fault.

**Reconciliation and concurrency.** I assume immutable IDs. If two rows in one sync disagree, the first wins. A later successful refresh replaces the entire snapshot, so edits or deletions can change the score even when the summary reports zero new IDs. In production I would compare counts and contents by ID, flag changes and removals, and block conflicting duplicates. Concurrent syncs currently publish in completion order. I would serialize writers per user or reject stale versions before enabling concurrency.

## 3. Reconstruct the score

For `user_1001`, the full snapshot has 631 rows. Only 168 lie in the 173 days from 2025-09-01 through 2026-02-20. The example uses mock totals to make the arithmetic checkable. The service omits those totals from its response.

| Signal | Evidence and calculation | Points |
|---|---|---:|
| A | Five qualifying months. Round 25 × 5 / 6. | +21 |
| B | €13,726.65 income / €10,253.31 essential debits ≈ 1.338753. Round 15 + 8 × (ratio − 1). | +18 |
| C | Six months each for rent, utilities, groceries, insurance and transit, plus two for healthcare. Round 25 × 32 / 36. | +22 |
| D savings | Three months finish with positive net savings. Round 25 × 3 / 6. | +13 |
| D balance | 54 negative daily closes. Round 10 × 54 / 173 and deduct. | −3 |
| D fees | One distinct fee debit. | −1 |
| D high risk | €25 / €11,427.53 ≈ 0.22%. The unrounded fraction is too small to deduct a whole point. | 0 |

Resilience is **13 − 3 − 1 = 9**. The total is **21 + 18 + 22 + 9 = 70**, inside MEDIUM. An analyst can read the four component points directly. The seven drivers already include the four parts of resilience, so adding the resilience subtotal again would double count it.

### Which side of a savings transfer counts?

I use the bank’s `savings` category and the linked account types. I select one source for the whole sync so account order and pagination cannot affect that choice.

| Linked accounts | Transfer into savings | Contribution to monthly savings |
|---|---|---:|
| Checking only | €200 checking debit | +€200 |
| Savings only | €200 savings credit | +€200 |
| Both | €200 checking debit and €200 savings credit | +€200 from the savings account |

A withdrawal reverses the sign. I sum the selected amounts each month and count only strictly positive months. All original amounts retain their signs for daily balances. A credit still qualifies for regularity under the supplied rule. The account preference assumes linked savings accounts capture the user's savings. It can miss transfers to external accounts, including when a linked savings account has no activity.

**Changing the savings rule.** I calculate `savingsCents` during sync because the full account list is available there. Changing which side counts would require a fresh sync. To support rescoring the same snapshot under different rules, I would store each transaction’s account type and the set of linked account types, then choose the source in `scoring/metrics.ts`. The set matters because an empty linked savings account has no transaction rows.

For `user_1003`, three €200 checking debits in the window ending 2026-02-20 add 13 savings points. The score rises from 66 to 79. For `user_1007`, six positive savings months in the window ending 2027-06-30 add 25 points, moving the score from 66 to 91.

### Balance sensitivity

I assume €0 immediately before the first day of synchronized history. In the same pass over the snapshot, I sum all transactions before `from` into an opening balance, group in-window movements by UTC day and ignore later transactions. Only in-window days count toward the penalty. In a hypothetical history starting before August, €150 left over from August covers €150 rent on September 1. Without that carry, a September 25 payday would leave 24 estimated negative closes.

For `as_of=2027-06-30`, I compared opening estimates from all flows through 2026-12-31 with the sum of the mock bank's account balances. Among eight positive opening estimates the ratios ranged from 0.73× (`user_1010`) to 43.21× (`user_1003`, €47,535.43 versus €1,100). The other two estimates were €0 for `user_1005` and −€24,629.22 for `user_1006`.

I selected three examples below to illustrate the effect on scoring. Each arrow shows the effect of replacing a fresh €0 start on January 1 with the estimated opening.

| Mock user | Estimated opening | Bank balance, undated | Negative days | Score |
|---|---:|---:|---:|---:|
| `user_1002` | €36,152.08 | €16,400 | 24 → 0 | 94 → 95 |
| `user_1008` | €20,314.73 | €1,650 | 132 → 0 | 51 → 58 |
| `user_1009` | €71,976.87 | €27,800 | 24 → 0 | 99 → 100 |

These differences show how sensitive the score is to the opening assumption. The bank gives no effective date for its balances, so I cannot tell which score is more accurate. For `user_1008`, using only December's net flow would give 144 negative days. I found no basis for choosing that cutoff. A dated balance and complete, reconciled transaction history would give a better starting point.

Across all ten users and the entire sync range, none of 82 savings credits had an equal same-day debit in the same user’s linked accounts. That check cannot establish where the money came from. If a matching debit is missing, the estimated balance can be inflated. The same credit can also qualify a month for regularity and net savings. In the window ending 2026-02-20, `user_1010` earned 13 points from each of those signals with only a savings account.

### Reading the evidence flag

`evidence_status` describes the presence of transactions within the requested window. A credit and debit that cancel out still give `ACTIVITY_OBSERVED`. An earlier deficit carried through an empty window can produce negative balance days while the status remains `NO_ACTIVITY`. Both outcomes return HTTP 200 when coverage is complete.

To compare two zero scores, run the following against the mock profiles.

```sh
for id in user_1005 user_1006; do
  base="http://127.0.0.1:3000/api/users/$id"
  curl -sS -X POST "$base/sync"
  curl -sS "$base/reliability?as_of=2026-02-20"
done
```

In the reference run, `user_1005` returned `NO_ACTIVITY`. The first observed transaction was dated 2027-01-01. The bank gives no account opening date, so the reason for the gap remains unknown. For the window ending 2027-06-30, the same user had 24 estimated negative closes before the January 25 income credit. With no recorded earlier cash flow, the opening estimate was still €0.

The reliability endpoint returned `ACTIVITY_OBSERVED` for `user_1006`. I counted 27 transactions within the scoring window in the Banking API data. Ten consistency points were offset by a ten-point estimated balance deduction.

### Why these details matter

- **Presence differs from earned income.** A €300 deposit followed by a €300 withdrawal on the same savings account in one month gives zero net savings and zero net cash flow. The credit still qualifies the month for regularity under the supplied rule. It adds nothing to coverage income.
- **A zero and a null carry different evidence.** With €100 essential debits and no income the coverage ratio is 0. With no essential debits it is null. Both earn zero points. With no qualifying purchases the high-risk percentage is also null and attracts no penalty.
- **Display is separate from scoring.** A ratio of 1.5626 displays as 1.56 but earns 20 points. Scoring the display would give 19. The percentage field uses percent units, so 0.22 means 0.22%.
- **Order cannot determine a daily close.** A debit and matching credit on one day have zero net movement. A deficit left overnight persists through days without transactions. On the example history an assumed €0 opening balance produced 54 negative closes. Starting at €1,000 produced 40. Neither proves an overdraft.
- **Bands amplify assumptions.** The example for `user_1004` scores 49. Its 16.13% high-risk share deducts four points. Moving the full-penalty threshold from 20% to 25% would deduct three and move the same person to MEDIUM at 50. Risk should examine these changes before adopting a threshold.

## 4. Verify a change

Run `npm run typecheck` and `npm test` before using the live bank. The test suite uses real Express handlers and a simulated fetch boundary. Supertest needs permission to open a temporary local port.

```sh
for zone in UTC Europe/Berlin America/Los_Angeles Asia/Tokyo; do
  TZ="$zone" npm test || exit 1
done
```

| If this breaks | Check first |
|---|---|
| Missing rows or duplicate counts | [Sync tests](tests/sync.test.ts) exercise cursor encoding, empty pages, expanded coverage, late postings and repeated IDs. |
| Invalid data reaches the store | [Sync tests](tests/sync.test.ts) reject another user's account, unknown account types, non-EUR data, conflicting dictionary entries and invalid amounts. |
| Savings points change with account visibility | [Sync tests](tests/sync.test.ts) cover checking-only transfers, refunds to checking and transfers visible on both sides. |
| A failed sync affects a score | Check the last-page failure test and the single publication point in [app.ts](src/app.ts). |
| Eligible dates change by host | [Date tests](tests/dates.test.ts) cover month ends, leap days and year rollover. |
| Drivers disagree with points | [Scoring tests](tests/scoring.test.ts) use hand-calculated totals, reversed input, rounding boundaries and clamping. |
| GET depends on the bank or leaks data between users | [API tests](tests/api.test.ts) check local reads, user isolation, errors and coverage. |

For a live comparison, discover the IDs at the bank root, sync each user, read the scores, repeat the sync and compare the complete responses. I verified 15 accounts and 2,596 distinct transactions. On replay every user had zero new transactions, and all 90 responses matched across nine dates per user. I also checked that signed drivers summed to the raw points before clamping.

| Mock user | Accounts | Rows | Score on 2026-02-20 | Score on 2027-06-30 |
|---|---:|---:|---:|---:|
| `user_1001` | 2 | 631 | 70 | 88 |
| `user_1002` | 2 | 390 | 85 | 95 |
| `user_1003` | 1 | 333 | 79 | 84 |
| `user_1004` | 1 | 309 | 49 | 55 |
| `user_1005` | 1 | 36 | 0 | 62 |
| `user_1006` | 2 | 99 | 0 | 0 |
| `user_1007` | 1 | 181 | 27 | 91 |
| `user_1008` | 2 | 254 | 84 | 58 |
| `user_1009` | 2 | 330 | 94 | 100 |
| `user_1010` | 1 | 33 | 26 | 26 |

The other dates were 2026-02-01, 2026-02-28, 2026-03-31, 2026-06-15, 2026-09-30, 2026-12-31 and 2027-02-28.

## 5. Production discussion

These are proposed decisions for a later phase. No production deployment or real credit decision is part of this exercise.

**First establish trust in the inputs.** Ask the bank owner for per-account completeness bounds, stable pagination, correction and deletion semantics, and dated balances. Engineering would reconcile counts and amounts against the provider and publish a new snapshot only after discrepancies are resolved. If account loss means consent was revoked, stop access and enforce deletion rules. Serving the previous snapshot is appropriate for a transient outage only while the data remains authorized and sufficiently fresh.

**Make the result reviewable.** Risk and Data Science should define the outcome being predicted and test whether the signal adds value. Compare missingness, band changes and errors for irregular earners, cash users and people with partial account coverage. Risk should define what evidence is sufficient and when to request additional information. Product should give analysts a review path. A LOW band alone cannot establish inability to pay.

**Roll out reversibly.** Before a policy change, keep a record of the input snapshot, dictionary, model, date and explanation version under an agreed retention policy. Run candidate and current rules on the same inputs. Review band flips near 49/50 and 74/75, then stage rollout with a rollback switch. Preserve historical explanations. Consumers should depend on documented fields and codes rather than parsing English text.

**Scale at measured bottlenecks.** Sync makes three metadata requests plus one per transaction page, with at least one page per account. Suppose each of 10 million users has one account and exactly 260 transactions. At 15 per page that takes 18 pages per user, or 10 million × (3 + 18) = 210 million calls for a full refresh. Establish bank quotas and a freshness objective before committing to a cadence. Negotiate change tracking with reconciliation before increasing parallelism.

GET scans the user's stored transactions and dictionary once, then visits each date in the window. During sync both old and staged snapshots occupy memory. When memory or replication requires it, move the snapshot pointer and rows to durable storage indexed by user and date. If measured read latency still misses the target, aggregate closed months while keeping daily movements for partial dates and balance carry.

**Investigate safely.** This exercise logs startup only. A bad bank key and a bank outage can both yield `502 BANKING_API_ERROR`. In production I would log sanitized failure classes and request IDs for upstream and unexpected errors. Track sync completion rate, last successful coverage, bank latency, rate limits and rejected rows separately from score latency. In an incident, identify the affected provider and time range using request IDs and aggregate counters. Keep bearer tokens, raw transactions and customer identifiers out of logs. Pause publication of suspect data, reconcile against the bank and resume after validating representative scores. Restore the last authorized snapshot only when its coverage and freshness still meet the consumer's needs.
