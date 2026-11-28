// The parts of the quality sub-score as every surface names them (XLAP-027,
// epic 41 §3.6, FR-212): the Overview sub-score breakdown, the shareable
// report and the Ask context. From provisional-8 the `smells` part is
// replaced by `antipatterns` ("Anti-patterns"); smells stay listed on the
// Type Safety tab but are not a score part. A snapshot scored with an earlier
// formula keeps its stored `smells` part, labelled as the earlier formula.
// Reads report_subscore.detail (healthScore.js qualityScore: `parts`,
// `part_weights`). Pure: no I/O.
import { QUALITY_PARTS } from './healthScore.js';

/** Display label per scored quality part (healthScore.js QUALITY_PARTS keys). */
export const QUALITY_PART_LABELS = Object.freeze({
  duplication: 'Duplication',
  dead_code: 'Dead code',
  antipatterns: 'Anti-patterns',
  docs_todo: 'TODOs',
  tests: 'Tests',
});

/** Parts only a snapshot scored with an earlier formula has. */
const LEGACY_PART_LABELS = Object.freeze({ smells: 'Smells (earlier formula)' });

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const fmt = (n) => String(Math.round(n * 10) / 10);

/**
 * The quality sub-score's parts in QUALITY_PARTS order (then any earlier
 * formula's parts the detail holds): `{ key, label, score, weight, analysed }`.
 * A part stored as null (left out, weights renormalised) is not analysed; a
 * part the detail does not have is not listed. [] without parts.
 * @param {{parts?: Record<string, number|null>, part_weights?: Record<string, number>}|null|undefined} detail
 */
export function qualityPartRows(detail) {
  const parts = detail?.parts;
  if (!parts || typeof parts !== 'object') return [];
  const weights = detail.part_weights ?? {};
  const labels = { ...QUALITY_PART_LABELS, ...LEGACY_PART_LABELS };
  const keys = [...Object.keys(QUALITY_PARTS), ...Object.keys(LEGACY_PART_LABELS)].filter((k) => k in parts);
  return keys.map((key) => {
    const analysed = isNum(parts[key]);
    return {
      key,
      label: labels[key],
      score: analysed ? parts[key] : null,
      weight: analysed && isNum(weights[key]) ? weights[key] : null,
      analysed,
    };
  });
}

/**
 * Part rows as one line: "Duplication 90 · Dead code 80 · Anti-patterns 75 ·
 * TODOs 100 · Tests 50"; a part left out reads "<label> not analysed", or is
 * dropped with `analysedOnly` (HELP-014: the Ask context sends scored values only).
 * @param {Array<{label: string, score: number|null, analysed: boolean}>} rows
 * @param {{analysedOnly?: boolean}} [options]
 */
export function partRowsText(rows, { analysedOnly = false } = {}) {
  return (rows ?? [])
    .filter((r) => r.analysed || !analysedOnly)
    .map((r) => (r.analysed ? `${r.label} ${fmt(r.score)}` : `${r.label} not analysed`))
    .join(' · ');
}

/** qualityPartRows → partRowsText. */
export function qualityPartsText(detail, options) {
  return partRowsText(qualityPartRows(detail), options);
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const count = (v) => (isNum(v) && v > 0 ? v : 0);

/**
 * The report's Anti-patterns line for the scored part (reportModel quality
 * section `antipatterns`): the scored file-rule pairs by highest severity and
 * the findings they come from, or why the part was left out.
 * @param {{scored?: boolean, scoredPairs?: number, scoredBySeverity?: {error?: number, warning?: number}, findings?: number}|null|undefined} ap
 */
export function antipatternsPartText(ap) {
  if (!ap?.scored) {
    return "Not scored: no rule is at default maturity for this repository's languages, so the part is left out of the quality score.";
  }
  const sev = ap.scoredBySeverity ?? {};
  const pairs = count(ap.scoredPairs);
  const findings = count(ap.findings);
  return (
    `the score counts ${plural(pairs, 'file-rule pair')} (${count(sev.error)} error, ${count(sev.warning)} warning; ` +
    `each rule once per file, at its highest severity) from ${plural(findings, 'default, high-confidence finding')}`
  );
}

/** The report's note on smells: listed on Type Safety, not a score part. */
export function smellsUnscoredText() {
  return 'not scored (listed on Type Safety; the quality score counts anti-patterns instead)';
}
