// Report wording for verified duplication and trend comparability
// (DUPACC-006), shared by the HTML and Markdown renderers so both say the
// same thing. Plain text: each renderer escapes it. Pure.

/** Change-column text for a delta across a methodology boundary. */
export const NOT_COMPARABLE = 'Not comparable';

/**
 * What a stored duplication reason means, in plain words (DUPHL-004, epic 49
 * FR-242). The one table the reports, the risk detail and the AI and help
 * contexts draw on, so a raw reason code is never shown to a user.
 */
export const REASON_TEXT = Object.freeze({
  reanalysis_required: 'this analysis predates verified duplication detection; re-analyse to measure it',
  candidate_budget: 'The repository has more repeated code shapes than one run checks, so the figure is a lower bound.',
  grouping_budget: 'The run verified more matching code than it could group in one pass, so the figure is a lower bound.',
});

/** The sentence for an incomplete analysis whose reason is unknown or missing. */
export const INCOMPLETE_FALLBACK_TEXT = 'The analysis stopped before it checked every possible match, so the figure is a lower bound.';

const INCOMPLETE_REASONS = Object.freeze(['candidate_budget', 'grouping_budget']);

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const fmt = (n) => n.toLocaleString('en-US');

/** Why duplication is not available for a report, e.g. "Not available: … re-analyse to measure it". */
export function duplicationUnavailableText(d) {
  const reason = d?.reason === 'reanalysis_required'
    ? REASON_TEXT.reanalysis_required
    : 'no verified duplication analysis is stored for this commit; re-analyse to measure it';
  return `Not available: ${reason}.`;
}

/** Whether a duplication summary is a lower bound: an available analysis that did not finish. */
export const isDuplicationLowerBound = (d) => d?.available !== false && (d?.incomplete === true || d?.status === 'incomplete');

/**
 * The plain-language explanation of an incomplete analysis: the reason's
 * sentence (a generic one for an unknown or missing reason), then "X of Y
 * candidate matches checked." when the counters are known. X is the
 * candidates checked, Y those plus the ones skipped. Takes a stored
 * metric_duplication_analysis row (candidate_count, skipped_count) or a
 * query / report summary (candidates, skipped).
 */
export function duplicationIncompleteText(analysis) {
  const reason = analysis?.reason;
  const sentence = INCOMPLETE_REASONS.includes(reason) ? REASON_TEXT[reason] : INCOMPLETE_FALLBACK_TEXT;
  const checked = count(analysis?.candidate_count ?? analysis?.candidates);
  const skipped = count(analysis?.skipped_count ?? analysis?.skipped);
  if (checked === null || skipped === null) return sentence;
  return `${sentence} ${fmt(checked)} of ${fmt(checked + skipped)} candidate matches checked.`;
}

/** A duplicated-line share as shown: "at least 15%" for a lower bound, else the percentage as given. */
export const duplicationShareText = (d, percent) => (isDuplicationLowerBound(d) ? `at least ${percent}` : percent);

/**
 * Qualifiers after the duplication numbers: the test scope (only when the
 * model states it) and an incomplete discovery. Never a raw reason code; the
 * explanation is duplicationIncompleteText, shown under the row.
 * @returns {string[]}
 */
export function duplicationQualifiers(d) {
  const out = [];
  if (typeof d?.includesTests === 'boolean') out.push(d.includesTests ? 'tests included' : 'tests excluded');
  if (d?.incomplete === true) out.push('incomplete analysis');
  return out;
}

/** Whether a trend has a methodology boundary. */
export const hasBoundary = (comparability) => comparability?.comparable === false && Array.isArray(comparability.boundaries) && comparability.boundaries.length > 0;

/** Boundary reasons of a trend (empty when comparable). */
export function boundaryReasons(comparability) {
  return hasBoundary(comparability) ? comparability.boundaries.map((b) => String(b?.reason ?? 'The scoring method changed between these analyses.')) : [];
}

/** Note on duplication risks left out of new / resolved across a boundary, or null. */
export function excludedRisksText(comparability) {
  const e = comparability?.excludedRisks;
  const n = Number.isInteger(e?.new) ? e.new : 0;
  const r = Number.isInteger(e?.resolved) ? e.resolved : 0;
  if (!hasBoundary(comparability) || !comparability.boundaries.some((b) => b?.kind === 'duplication')) return null;
  return `Duplication risks are not compared across this boundary (${n} new and ${r} resolved left out).`;
}
