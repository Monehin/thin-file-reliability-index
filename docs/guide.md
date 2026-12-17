# Reliability Index walkthrough

[README](../README.md) · [Scoring model](reference.md#scoring-model) · [API reference](reference.md#requests)

## How sync and scoring share data

Only sync contacts the bank. While it runs, scoring can still read the last complete snapshot.

```mermaid
flowchart TD
    post("POST /sync") --> build["Fetch every bank page<br/>Validate and deduplicate"]
    build -->|Failure| fail["Return an error<br/>Keep prior snapshot"]
    build -->|Replace on success| store[("In-memory snapshot<br/>per user")]
    get("GET /reliability") --> check{"Window covered?"}
    store -.->|Read only| check
    check -->|Yes| score["Score six months<br/>Return points and drivers"]
    check -->|No| reject["409 · No sync<br/>422 · Outside coverage"]
    classDef request fill:#183153,stroke:#183153,color:#ffffff
    classDef success fill:#dcfce7,stroke:#15803d,color:#14532d
    classDef failure fill:#fff3dc,stroke:#b45309,color:#78350f
    classDef process fill:#f1f5f9,stroke:#64748b,color:#1e293b
    class build,check process
    class post,get request
    class store,score success
    class fail,reject failure
```

[Sync](../src/sync/sync.ts) builds a temporary map keyed by transaction ID. [The route](../src/app.ts) replaces the user's snapshot in one operation. Even if the final page fails, a score can never mix earlier transactions with a new category dictionary.

## Reproduce the score

Start the service using the [setup instructions](../README.md#run-locally), then run these commands in another terminal.

```sh
user=http://127.0.0.1:3000/api/users/user_1001
curl -sS -X POST "$user/sync"
curl -sS "$user/reliability?as_of=2026-02-20"
```

The mock returned 631 transactions across two accounts. Of those, 168 fell in the 173 days from 2025-09-01 through 2026-02-20. Repeating the sync against unchanged data returned 0 new transactions and 631 duplicates.

| Component | Calculation | Points |
|---|---|---:|
| Income regularity | 25 × 5 qualifying months ÷ 6 months | 21 |
| Income coverage | €13,726.65 ÷ €10,253.31 ≈ 1.339. The [coverage rule](reference.md#scoring-model) gives 15 + 8 × (1.339 − 1). | 18 |
| Essential payments | 25 × 32 observed category-months ÷ 36 possible | 22 |
| Resilience | 3 positive savings months (+13), 54 negative days (−3), one fee (−1) and 0.22% high-risk spending (0) | 9 |
| **Total** | **21 + 18 + 22 + 9** | **70 (MEDIUM)** |

[Metrics](../src/scoring/metrics.ts) counts activity and totals signed cents. [Scoring](../src/scoring/score.ts) rounds each contribution before summing. The four resilience drivers already add up to 9, so count them only once.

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

## Balance sensitivity

For `user_1008` on 2027-06-30, carrying prior cash flow forward gave an estimated opening balance of €20,314.73. The bank reported €1,650 without a balance date. Compared with starting the window at €0, the estimate reduced negative days from 132 to 0 and raised the score from 51 to 58. Neither figure establishes the true balance.

Across all ten profiles, none of 82 savings credits had an equal same-day debit in the same user's linked accounts. A missing debit can inflate the estimated balance. The credit also counts toward income regularity even if it came from an internal transfer.

## Check the boundaries

After the example sync, try these `as_of` values.

| Date | HTTP | Reason |
|---|---:|---|
| 2026-02-29 | 400 | Invalid calendar date |
| 2026-01-31 | 422 | The window starts before coverage |
| 2026-02-01 | 200 | The window starts exactly on 2025-09-01 |
| 2027-06-30 | 200 | Last covered day |
| 2027-07-01 | 422 | One day beyond coverage |

Run `npm test` to check [failed refreshes and replay](../tests/sync.test.ts), [UTC dates](../tests/dates.test.ts), [scoring](../tests/scoring.test.ts) and [HTTP responses](../tests/api.test.ts) without contacting the bank.
