// The "Scoring method changed" trend marker (XLAP-027, epic 41 §3.6,
// FR-212). A trend whose snapshots were scored with different
// report_snapshot.weights_version values (trendQueries comparability: a
// `weights` boundary) marks the snapshot where the formula changed, so the
// jump is not read as the code getting better or worse. A duplication-only
// boundary is not a scoring method change. Shared by Overview and the
// shareable report. Pure: no I/O.

/** The marker's label. */
export const SCORING_METHOD_CHANGED = 'Scoring method changed';

/**
 * The weights_version change of a trend: `{ label, previous, current, text }`,
 * or null when both snapshots used the same formula.
 * @param {{comparable?: boolean, boundaries?: Array<{kind: string, previous?: string|null, current?: string|null}>}|null|undefined} comparability
 */
export function scoringMethodChange(comparability) {
  if (comparability?.comparable !== false || !Array.isArray(comparability.boundaries)) return null;
  const b = comparability.boundaries.find((x) => x?.kind === 'weights');
  if (!b) return null;
  const previous = b.previous ?? 'legacy';
  const current = b.current ?? 'unknown';
  return {
    label: SCORING_METHOD_CHANGED,
    previous,
    current,
    text: `${SCORING_METHOD_CHANGED} (${previous} → ${current}) at this snapshot: scores before and after are not comparable, so the jump is not a code change.`,
  };
}
