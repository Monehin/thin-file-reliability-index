# Thin-File Reliability Index

This TypeScript and Express service syncs EUR transactions from a Banking API. It calculates an explainable 0–100 score using only the user's last successful sync.

[Implementation guide](docs/guide.md) · [Scoring model](docs/reference.md#scoring-model) · [API reference](docs/reference.md#requests)

## Run locally

Use Node.js 22.13+ and npm. Tests simulate the bank and need no credentials.

```sh
npm ci
npm run typecheck
npm test
cp -n .env.example .env
```

Set `BANKING_API_BASE_URL` and `BANKING_API_KEY` in `.env`, then run `npm start`.

## Example requests

```sh
curl -sS -X POST http://127.0.0.1:3000/api/users/user_1001/sync
curl -sS 'http://127.0.0.1:3000/api/users/user_1001/reliability?as_of=2026-02-20'
```

In the mock data, the first sync found 631 transactions across two accounts. Repeating it returned 0 new and 631 duplicates. The 168 transactions from 2025-09-01 through 2026-02-20 scored **70 (MEDIUM)**. See the [worked example](docs/guide.md#reproduce-the-score) for the calculation and response.

## Assumptions and scope

- I assume immutable transaction IDs, stable pagination and complete history for every linked account over the bank's advertised range. A failed sync preserves the previous snapshot.
- The window includes the month of `as_of` through that date inclusive and the five preceding calendar months, all in UTC. GET returns 400 for invalid dates, 409 before a successful sync and 422 for incomplete coverage. See [coverage and errors](docs/reference.md#coverage-and-failures).
- I left out persistence, concurrent sync coordination, automatic retries, authentication, deployment and background jobs.

## Decisions and trade-offs

| Decision | Choice | Why within this timebox | Limitation or risk | Production trigger or next step |
|---|---|---|---|---|
| Sync | Fetch full history | A date cutoff misses late postings | More calls as history grows | Request a change feed if quotas limit refreshes |
| Storage | Replace transactions and categories together in memory | Prevents partial reads without a database | Restart clears history | Persist snapshots when recovery or replicas matter |
| Savings | Prefer the savings side, otherwise use checking | Summing both sides cancels a deposit | Linked savings can hide external transfers | Match transfers by bank ID when available |
| Balance | Start at €0 on `synced_from` and carry flows forward | Resetting each window discards earlier surpluses | Missing entries distort later balances | Reconcile against dated balances |
| Empty window | Return 0 (LOW) with `NO_ACTIVITY` | The model sets no activity minimum | Clients may ignore the flag | Agree on eligibility with Risk |

## Scoring limitations and bias

I haven't validated the weights against repayment outcomes. Scoring before payday can disadvantage irregular earners. [Two savings examples](docs/reference.md#scoring-limitations-and-bias) show how internal transfers alone can score **50 (MEDIUM)** and how linking an empty savings account can lower a score without any change in spending.

**Assumption to validate with Risk.** I treat a fully covered window with no activity as scoreable. Risk should confirm whether these users should be ineligible instead.

## Production risks in priority order

I would address these in order while working with mock data.

1. **Data integrity.** Reconcile missing accounts, corrections and balances. Alert on stale snapshots because one unknown category or account type blocks a refresh.
2. **Fairness.** Measure errors across income patterns and history lengths. Define minimum evidence and a human review process before using scores in decisions.
3. **Privacy.** Before using any real data, enforce account-level access, encryption, retention and deletion rules.

## Time allocation

The first working version took about **3½ hours**, including documentation.

| Activity | Approximate time |
|---|---:|
| API exploration and scoring decisions | 60 min |
| Implementation and refactoring | 45 min |
| Tests and live checks | 75 min |
| Documentation | 30 min |
| Final review | 30 min |
| **Total within the timebox** | **4 hours** |

After the timebox, I spent about 30 minutes fixing and retesting savings direction and URL validation.

## AI disclosure

I chose the scoring assumptions and used OpenAI Codex to explore the API, write and refactor code, create tests and documentation, and run checks. An AI reviewer challenged the balance, savings and empty-window rules. I verified the results with hand calculations and repeated syncs for all ten mock users.
