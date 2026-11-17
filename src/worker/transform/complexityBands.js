// Pure complexity transforms for metric_function (FR-012). No I/O.
//
// Cyclomatic complexity is McCabe's: one path through the function plus one
// per decision point counted at parse time (raw_function.decision_points; the
// per-language node lists live in src/worker/parse/languages/).
//
// Band cut-offs (metric_function.band), on cyclomatic complexity:
//   low        1..5    straight-line or lightly branching code
//   moderate   6..10   fine; 10 is the default "warn" threshold on the Complexity screen
//   high       11..20  worth a look; 20 is the default "critical" threshold
//   very_high  21+     hard to test and change safely
// The screen's thresholds toggle (10/20 or 15/30, FR-014) re-colours the
// display; the stored band is fixed so it stays comparable across runs.

/** Upper bound (inclusive) of each band; anything above `high` is `very_high`. */
export const BAND_CUTOFFS = Object.freeze({ low: 5, moderate: 10, high: 20 });

function assertNonNegativeInteger(value, name) {
  if (!Number.isInteger(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative integer (got ${JSON.stringify(value)})`);
  }
}

/**
 * Cyclomatic complexity for a function with `decisionPoints` decision points.
 *
 * @param {number} decisionPoints  raw_function.decision_points
 * @returns {number}
 */
export function cyclomaticOf(decisionPoints) {
  assertNonNegativeInteger(decisionPoints, 'decisionPoints');
  return decisionPoints + 1;
}

/**
 * Band for a cyclomatic complexity value (see the cut-offs above).
 *
 * @param {number} cyclomatic  >= 1
 * @returns {'low'|'moderate'|'high'|'very_high'}
 */
export function bandOf(cyclomatic) {
  if (!Number.isInteger(cyclomatic) || cyclomatic < 1) {
    throw new TypeError(`cyclomatic must be an integer >= 1 (got ${JSON.stringify(cyclomatic)})`);
  }
  if (cyclomatic <= BAND_CUTOFFS.low) return 'low';
  if (cyclomatic <= BAND_CUTOFFS.moderate) return 'moderate';
  if (cyclomatic <= BAND_CUTOFFS.high) return 'high';
  return 'very_high';
}
