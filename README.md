# Thin-File Reliability Index

A single TypeScript and Express 5 process synchronizes EUR transactions from a mock Banking API. Scoring uses only the last completed local snapshot. See the [walkthrough](GUIDE.md) for a worked calculation, failure checks and production trade-offs.

## Run locally

Use Node.js 22.13+ and npm. Vitest and Supertest simulate the bank, so tests run without credentials.

```sh
npm ci
npm run typecheck
npm test
cp .env.example .env
```

Set `BANKING_API_BASE_URL` and `BANKING_API_KEY` in your local `.env` using the supplied Banking API settings. The mock accepts a dummy bearer token. You can find the API specification at `/openapi.yaml` on the bank's server.

```sh
npm start
```

In another terminal, try the deployed data.

```sh
curl -sS -X POST http://127.0.0.1:3000/api/users/user_1001/sync
curl -sS 'http://127.0.0.1:3000/api/users/user_1001/reliability?as_of=2026-02-20'
```

The first sync found 2 accounts and 631 transactions from 2025-09-01 through 2027-06-30. Of those, 168 fall in the example scoring window. Repeating the sync returned 0 new and 631 duplicates. An ID counts as a duplicate if it appeared earlier in the request or in the previous snapshot.

The GET scores 2025-09-01 through 2026-02-20 inclusive, returning **70 (MEDIUM)**. I use `from` for the window start and `as_of` for the inclusive end. I added `points` and `evidence_status` to GET and `synced_to` to POST. I omitted `good_months` because the example leaves it undefined.

## Coverage and failures

User IDs accept ASCII letters, digits, underscores and hyphens. Sync follows each account’s cursors to null. I assume stable pages and full coverage of the advertised range for every linked account. Silent omissions are undetectable. Each bank request times out after five seconds by default. A failed sync preserves the previous snapshot. Retry the full POST after transient failures.

GET requires one completed snapshot covering the UTC month of `as_of` through that date inclusive, plus the five preceding calendar months. A covered window returns HTTP 200 with an evidence flag.

| `evidence_status` | Meaning |
|---|---|
| `ACTIVITY_OBSERVED` | At least one transaction, even if net cash flow is zero. Evidence quality remains unknown. |
| `NO_ACTIVITY` | No transactions in the window. The model returns 0 (LOW) with an explanation. An earlier deficit can still affect estimated negative days. |

Errors use `{"error":{"code":"INVALID_AS_OF","message":"Supply one valid as_of date in YYYY-MM-DD format."}}`.

| HTTP | Codes |
|---|---|
| 400 | `INVALID_AS_OF` for missing, repeated or invalid dates, `INVALID_USER_ID` for unsupported IDs, `INVALID_PATH` for malformed path encoding |
| 404 | `USER_NOT_FOUND` on bank lookup, `NOT_FOUND` for unknown routes |
| 409 | `USER_NOT_SYNCED` |
| 422 | `NO_ACCOUNTS`, `INSUFFICIENT_COVERAGE`, `UNSUPPORTED_CURRENCY` |
| 502 | `BANKING_API_ERROR`, `INVALID_BANKING_RESPONSE`, `INVALID_CATEGORY_DICTIONARY`, `INVALID_PAGINATION` |
| 503 / 504 | `BANKING_API_UNAVAILABLE` on rate limiting / `BANKING_API_TIMEOUT` |
| 500 | `INTERNAL_ERROR` |

## Scoring assumptions

I aggregate signed amounts in cents through `as_of`. Only the opening balance uses prior history. I round each award and penalty magnitude before summing. Displayed ratios and percentages round to two decimals.

| Signal | Rule | Example points |
|---|---|---:|
| A. Regularity | Any credit or `income` transaction qualifies a month. Award 25 × qualifying months / 6. | +21 |
| B. Coverage | Positive `income` divided by absolute `essential` debits. Interpolate linearly between 0× → 0, 1× → 15, 2× → 23 and 3× → 25, capped at 25. No expenses gives null and zero points. | +18 |
| C. Consistency | Award 25 × distinct essential code-month pairs / (6 × all essential codes in the dictionary). Refunds count for presence. | +22 |
| D. Savings | Award 25 × months with positive net `savings` / 6. If any savings account is linked, count only savings-account credits minus withdrawals. Otherwise, count checking debits into savings minus credits back. | +13 |
| D. Balance | Start at €0 on `synced_from`. Carry all signed cash flow, including transfers, through inactive days. Deduct 10 × negative daily closes / calendar days, counting only days in the window. | −3 |
| D. Fees | Deduct one per distinct `fees` debit, capped at five. | −1 |
| D. High risk | Divide `high_risk` debits by total `essential`, `discretionary` and `high_risk` debits. Deduct 5 × min(share / 0.20, 1). No spending gives null and zero penalty. | 0 |

Coverage earns points fastest up to 1×, where income meets essential expenses. I sum the four signed adjustments for D and clamp A + B + C + D once to 0–100. LOW covers 0–49, MEDIUM 50–74 and HIGH 75–100. Drivers explain each contribution and any clamping.

## Decisions and trade-offs

| Approach I chose | Alternative I considered | Why I chose this approach | Trade-off | When to revisit |
|---|---|---|---|---|
| **Sync** — Fetch the full advertised history. | Fetch only transactions dated since the last sync. | The bank filters by transaction date. A new posting dated last week could slip past yesterday’s cutoff. | More pages to fetch as history grows. | If bank quotas limit refresh frequency, ask for a feed of changes since the last sync. |
| **State** — Replace transactions and dictionary together in memory. | Publish each page and share a dictionary. | A failed refresh preserves the last complete score. Another user’s sync cannot change its categories. | Two snapshots coexist during refresh. Restarting clears both. | Use durable atomic updates for replicas or recovery. |
| **Savings** — Measure one side of transfers. | Sum raw signed amounts across accounts. | A €200 checking debit and its savings credit represent one deposit. Only the savings calculation adjusts the sign. | Preferring linked savings accounts can miss transfers to external savings accounts. | Ask the bank for transfer identifiers before matching individual entries. |
| **Balance** — Carry forward all prior synced cash flow. | Reset to €0 each window or look back one month. | Earlier savings can cover rent before payday. A shorter cutoff discards them. | Missing flows can distort every later window. | Reconcile against dated balances when available. |
| **Evidence** — Keep the score and flag empty windows. | Return 422 for no activity. | The model specifies no minimum activity. Clients can distinguish two zero scores without parsing text. | A consumer could ignore the flag. | Agree on an eligibility rule with Risk before rollout. |

## Scoring limitations and bias

| Limitation | Potential impact |
|---|---|
| No activity scores LOW | In the window ending 2026-02-20, `user_1005` had no rows and `user_1006` had 27. Both scored 0. |
| Incomplete history | The first transaction for `user_1005` appears on 2027-01-01. Starting from €0 gives 24 negative days before payday. The account opening date is unknown. |
| Internal transfers alone can reach MEDIUM | Moving €50 from checking to savings each month for six months, with both sides visible and no other activity, scores 50. The credits earn 25 regularity points and the deposits earn 25 savings points. |
| Linking an account can lower the score | Linking an empty savings account stops checking-side transfers from earning savings points, even when the transactions are unchanged. |
| Credits and missing transfers | Refunds count toward regularity. A savings credit without a matching debit can inflate the estimated balance. |
| Estimated balances | Across ten profiles, estimated openings on 2027-01-01 ranged from −€24,629 to €71,977. The bank gives no balance date, so the [comparison](GUIDE.md#balance-sensitivity) cannot establish actual error. |
| Payment patterns | Scoring before payday can disadvantage irregular earners. Walking to work can reduce essential category coverage. |
| Unvalidated weights | I have not validated the model against repayment outcomes. Small threshold changes can move users between bands. |

**Assumption to validate with Risk.** I assume a fully covered, empty window should return 0 (LOW) with `NO_ACTIVITY`. Risk should confirm whether these users should instead be ineligible for scoring.

## Production priorities

Privacy controls are a prerequisite for using real data. With mock data, I would check input quality first because it affects the validity of any fairness analysis.

1. **Data integrity.** Reconcile account coverage, transfers, corrections and balances. An unknown account type, unknown category code or non-EUR row blocks the entire refresh. Monitor changes to the bank’s account types and category dictionary, and alert on stale snapshots.
2. **Fairness and validity.** Test outcomes for thin histories and irregular earnings. Define minimum evidence requirements and provide human review.
3. **Privacy.** Enforce account-level access, encrypt records and set retention and deletion rules.

## Time and scope

I completed the first working package in about 3½ hours and used the remaining 30 minutes of the four-hour timebox for review.

| Work within the timebox | Approximate time |
|---|---:|
| API exploration and scoring decisions | 1 hour |
| Implementation and refactoring | 45 minutes |
| Tests, live checks, documentation and initial review | 1 hour 45 minutes |
| Review of the packaged solution | 30 minutes |
| **Total** | **4 hours** |

After the timebox, I spent about 30 more minutes reviewing feedback, correcting savings direction and URL validation, and verifying the changes.

I deliberately omitted automatic retries, concurrent sync coordination, persistence, authentication, deployment and background jobs. The response omits raw financial totals for privacy.

**AI disclosure.** I chose the scoring assumptions. I used OpenAI Codex to explore the Banking API, generate and refactor the implementation, write tests and documentation, and run checks. An AI reviewer challenged how I handled balances, savings transfers and empty windows. I used that feedback to revise the balance estimate, correct the savings calculation and add the evidence flag. I checked the results against hand-calculated examples and repeated live syncs for all ten test users.
