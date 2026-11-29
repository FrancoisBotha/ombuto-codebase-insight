// How report scores and severities are presented (Epic 5): the health score's
// tone and badge label (sidebar pill, Welcome rows, Overview badge) and the
// mapping of report_risk.severity onto the shared CRITICAL / WARNING / INFO
// severity system (src/renderer/lib/constants.js SEV). Shared by main (the
// report queries) and the renderer. Pure: no I/O.

/** Health score from which the badge is GOOD (green) and FAIR (yellow); below FAIR it is POOR (red). */
export const HEALTH_TONE_CUTOFFS = Object.freeze({ good: 80, fair: 60 });

/** Sub-score bar colours (screen spec: ≥70 green, ≥55 amber, else red). */
export const SUBSCORE_TONE_CUTOFFS = Object.freeze({ green: 70, yellow: 55 });

const isScore = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Tone and badge label for a health score (0..100).
 * @param {number|null|undefined} score
 * @returns {{tone: 'green'|'yellow'|'red'|'neutral', label: 'GOOD'|'FAIR'|'POOR'|null}}  neutral / null without a score
 */
export function healthTone(score) {
  if (!isScore(score)) return { tone: 'neutral', label: null };
  if (score >= HEALTH_TONE_CUTOFFS.good) return { tone: 'green', label: 'GOOD' };
  if (score >= HEALTH_TONE_CUTOFFS.fair) return { tone: 'yellow', label: 'FAIR' };
  return { tone: 'red', label: 'POOR' };
}

/**
 * Bar tone for one sub-score (0..100); neutral when not analysed.
 * @param {number|null|undefined} score
 * @returns {'green'|'yellow'|'red'|'neutral'}
 */
export function subscoreTone(score) {
  if (!isScore(score)) return 'neutral';
  if (score >= SUBSCORE_TONE_CUTOFFS.green) return 'green';
  if (score >= SUBSCORE_TONE_CUTOFFS.yellow) return 'yellow';
  return 'red';
}

/** How a weight-0 sub-score (stored, not scored; SCORE-003) is labelled on the Overview and in the reports. */
export const INFORMATION_ONLY_LABEL = 'Information only';

/**
 * Whether a stored sub-score is information only: weight 0 in report_subscore
 * (left out of the health score). Not-analysed and off rows (weight null) are not.
 * @param {{weight?: number|null, informationOnly?: boolean}|null|undefined} subscore
 * @returns {boolean}
 */
export function isInformationOnly(subscore) {
  return subscore?.informationOnly === true || subscore?.weight === 0;
}

const RISK_LEVEL =Object.freeze({ critical: 'critical', high: 'warning', medium: 'warning', low: 'info' });

/**
 * The shared severity level (SEV key) for a report_risk.severity.
 * @param {string} severity  low | medium | high | critical
 * @returns {'critical'|'warning'|'info'}  unknown severities are info
 */
export function riskLevel(severity) {
  return RISK_LEVEL[severity] ?? 'info';
}
