# API and scoring reference

[README](../README.md) · [Implementation guide](guide.md) · [Worked example](guide.md#reproduce-the-score)

## Requests

Both endpoints accept user IDs containing ASCII letters, digits, underscores and hyphens.

- `POST /api/users/{userId}/sync` takes no body. It follows each account’s cursors to null. The response includes the account count, new and duplicate transaction counts, and the inclusive range `synced_from` through `synced_to`. An ID counts as a duplicate if it appeared earlier in the request or in the previous snapshot.
- `GET /api/users/{userId}/reliability?as_of=YYYY-MM-DD` uses only the last successful snapshot. The response includes the score, band, metrics, component points, drivers and evidence status. `from` is the first day of the window and `as_of` is the inclusive end. I omitted `good_months` because the example leaves it undefined.

## Coverage and failures

I assume stable pages and full coverage of the advertised range for every linked account. Silent omissions are undetectable. Each bank request times out after five seconds by default. A failed sync preserves the previous snapshot. Retry the full POST after transient failures.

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

## Scoring model

The points below use `user_1001` on 2026-02-20. I aggregate signed amounts in cents through `as_of`. Only the opening balance uses prior history. I round each award and penalty magnitude before summing. Displayed ratios and percentages round to two decimals.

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

## Scoring limitations and bias

| Limitation | Potential impact |
|---|---|
| No activity scores LOW | In the window ending 2026-02-20, `user_1005` had no rows and `user_1006` had 27. Both scored 0. |
| Incomplete history | The first transaction for `user_1005` appears on 2027-01-01. Starting from €0 gives 24 negative days before payday. The account opening date is unknown. |
| Internal transfers alone can reach MEDIUM | With both accounts linked, moving €50 from checking to savings each month for six months earns **50 (MEDIUM)** with no income, bills or other activity. Each savings credit counts toward regularity (+25), and each month ends with positive net savings (+25). |
| Linking an empty savings account can lower the score | Start at €0 with only checking linked. A €50 savings debit on the first day of each of six months and no other activity scores **15** (+25 savings, −10 balance). Linking an empty savings account switches the calculation to that account. The checking debits lose all 25 savings points, so the score falls to **0** after clamping. |
| Credits and missing transfers | Refunds count toward regularity. A savings credit without a matching debit can inflate the estimated balance. |
| Estimated balances | Across ten profiles, estimated openings on 2027-01-01 ranged from −€24,629 to €71,977. The bank gives no balance date, so the [comparison](guide.md#balance-sensitivity) cannot establish actual error. |
| Payment patterns | Scoring before payday can disadvantage irregular earners. Walking to work can reduce essential category coverage. |
| Unvalidated weights | I have not validated the model against repayment outcomes. Small threshold changes can move users between bands. |
