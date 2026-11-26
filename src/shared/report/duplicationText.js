// Report wording for verified duplication and trend comparability
// (DUPACC-006), shared by the HTML and Markdown renderers so both say the
// same thing. Plain text: each renderer escapes it. Pure.

/** Change-column text for a delta across a methodology boundary. */
export const NOT_COMPARABLE = 'Not comparable';

const REASON_TEXT = Object.freeze({
  reanalysis_required: 'this analysis predates verified duplication detection; re-analyse to measure it',
});

/** Why duplication is not available for a report, e.g. "Not available: … re-analyse to measure it". */
export function duplicationUnavailableText(d) {
  const reason = REASON_TEXT[d?.reason] ?? 'no verified duplication analysis is stored for this commit; re-analyse to measure it';
  return `Not available: ${reason}.`;
}

/**
 * Qualifiers after the duplication numbers: the test scope (only when the
 * model states it) and an incomplete discovery.
 * @returns {string[]}
 */
export function duplicationQualifiers(d) {
  const out = [];
  if (typeof d?.includesTests === 'boolean') out.push(d.includesTests ? 'tests included' : 'tests excluded');
  if (d?.incomplete === true) out.push(`incomplete analysis${typeof d.reason === 'string' && d.reason ? ` (${d.reason})` : ''}`);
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
