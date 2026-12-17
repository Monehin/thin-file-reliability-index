import { summarize, type Summary } from './metrics.js';
import { WINDOW_MONTHS } from './window.js';
import type { DateRange, Snapshot } from '../shared/types.js';

const MAX_COMPONENT_POINTS = 25;
const MAX_BALANCE_PENALTY = 10;
const MAX_FEE_PENALTY = 5;
const MAX_RISK_PENALTY = 5;
const FULL_RISK_SHARE = 0.20;

type EvidenceStatus = 'NO_ACTIVITY' | 'ACTIVITY_OBSERVED';

export function scoreBand(value: number) {
  if (value >= 75) return 'HIGH';
  if (value >= 50) return 'MEDIUM';
  return 'LOW';
}

export function coveragePoints(ratio: number | null): number {
  if (ratio === null) return 0;
  if (ratio <= 1) return Math.round(15 * ratio);
  if (ratio <= 2) return Math.round(15 + 8 * (ratio - 1));
  return Math.round(23 + 2 * Math.min(ratio - 2, 1));
}

function proportionalPoints(count: number, total: number) {
  return Math.round(MAX_COMPONENT_POINTS * count / total);
}

function contributions(summary: Summary) {
  const {
    incomeMonths, income, essentials, essentialPairs, possiblePairs,
    savingsMonths, negativeDays, days, fees, highRisk, spending,
  } = summary;
  const riskWeight = MAX_RISK_PENALTY / FULL_RISK_SHARE;
  const riskPenalty = spending
    ? Math.min(MAX_RISK_PENALTY, Math.round(riskWeight * highRisk / spending))
    : 0;

  // Round penalty magnitudes before negating so a half point costs one point.
  return {
    regularity: proportionalPoints(incomeMonths, WINDOW_MONTHS),
    coverage: coveragePoints(essentials ? income / essentials : null),
    consistency: proportionalPoints(essentialPairs, possiblePairs),
    savings: proportionalPoints(savingsMonths, WINDOW_MONTHS),
    balance: -Math.round(MAX_BALANCE_PENALTY * negativeDays / days),
    fees: -Math.min(fees, MAX_FEE_PENALTY),
    risk: -riskPenalty,
  };
}

// Scale integer totals first so exact ties like 201 / 200 display as 1.01.
function displayRatio(numerator: number, denominator: number) {
  return Math.round(numerator * 100 / denominator) / 100;
}

function explain(message: string, points: number) {
  const signed = points > 0 ? `+${points}` : String(points);
  return `${message} (${signed} ${Math.abs(points) === 1 ? 'point' : 'points'})`;
}

function describe(summary: Summary, points: ReturnType<typeof contributions>, syncedFrom: string) {
  const {
    hasActivity, incomeMonths, income, essentials, essentialPairs, possiblePairs,
    savingsMonths, negativeDays, days, fees, highRisk, spending,
  } = summary;
  const displayedCoverage = essentials ? displayRatio(income, essentials) : null;
  const riskPercent = spending ? displayRatio(100 * highRisk, spending) : null;
  const drivers = [
    explain(`Income or credit activity in ${incomeMonths} of ${WINDOW_MONTHS} months`, points.regularity),
    explain(displayedCoverage === null
      ? 'No essential expenses observed to measure income coverage'
      : `Income was ${displayedCoverage.toFixed(2)} times essential expenses`, points.coverage),
    explain(`Essential activity in ${essentialPairs} of ${possiblePairs} category-months`, points.consistency),
    explain(`Positive net savings in ${savingsMonths} of ${WINDOW_MONTHS} months`, points.savings),
    explain(`Estimated balance below zero on ${negativeDays} of ${days} days, starting from €0 on ${syncedFrom}`, points.balance),
    explain(`${fees} late fee ${fees === 1 ? 'event' : 'events'}`, points.fees),
    explain(riskPercent === null
      ? 'No qualifying spending to assess high-risk activity'
      : `${riskPercent}% of observed spending classified as high risk`, points.risk),
  ];
  if (!hasActivity) {
    drivers.unshift('No transactions were observed in the scoring window.');
  }

  return {
    metrics: {
      income_regularity: displayRatio(incomeMonths, WINDOW_MONTHS),
      income_coverage_ratio: displayedCoverage,
      essential_payments_consistency: displayRatio(essentialPairs, possiblePairs),
      positive_savings_months: savingsMonths,
      negative_balance_days: negativeDays,
      late_fee_events: fees,
      high_risk_spending_percentage: riskPercent,
    },
    drivers,
  };
}

export function score(snapshot: Snapshot, window: DateRange) {
  const summary = summarize(snapshot.transactions.values(), snapshot.categories, window);
  const evidenceStatus: EvidenceStatus = summary.hasActivity ? 'ACTIVITY_OBSERVED' : 'NO_ACTIVITY';
  const points = contributions(summary);
  const resilience = points.savings + points.balance + points.fees + points.risk;
  const raw = points.regularity + points.coverage + points.consistency + resilience;
  const index = Math.max(0, Math.min(100, raw));
  const { metrics, drivers } = describe(summary, points, snapshot.coverage.from);
  if (raw !== index) drivers.push(`The score of ${raw} was adjusted to the permitted limit of ${index}.`);

  return {
    from: window.from, as_of: window.to, currency: 'EUR',
    reliability_index: index, score_band: scoreBand(index),
    evidence_status: evidenceStatus,
    metrics,
    points: {
      income_regularity: points.regularity,
      income_coverage: points.coverage,
      essential_payments_consistency: points.consistency,
      resilience,
    },
    drivers,
  };
}
