// Pure view-model for the epic 14 trends versus the previous snapshot (FR-089,
// FR-090, TREND-006). Turns the trends:* IPC answers
// (src/main/queries/trendQueries.js) into what Overview, Complexity and
// Welcome render: "▼/▲ n since <date>" badges with green (better) / red
// (worse) tones, the trend card's first-snapshot note, the new and resolved
// risks, the Complexity Δ cell and the Welcome change status. No DOM, no IPC,
// no Vue (tests/unit/renderer/trendModel.test.js).
//
// XLAP-027 (epic 41 §3.6, FR-212): a trend across a weights_version change
// carries `scoringMarker` ("Scoring method changed"), shown on the chart so the
// jump is not read as the code improving or getting worse.
import { scoringMethodChange } from '../../shared/report/scoringMethod.js';

/** Trends start from the first analysed snapshot; nothing is back-filled (epic 14 §3, out of scope). */
export const TREND_START_NOTE =
  'Trends start from the first analysed snapshot. Re-analyse after new commits to see what moved; earlier history is not back-filled.';

/** Foreground per trend tone. */
export const TREND_FG = Object.freeze({
  better: 'var(--om-success)',
  worse: 'var(--om-danger)',
  same: 'var(--om-text-muted)',
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Seconds since epoch → "10 Oct" (local date); null when unknown. */
export function formatSinceDate(seconds) {
  if (!isNum(seconds)) return null;
  const d = new Date(seconds * 1000);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The date a trend is measured from: when the previous snapshot was analysed (its commit date as a fallback). */
function sinceOf(previous) {
  return formatSinceDate(previous?.analysedAt) ?? formatSinceDate(previous?.committedAt);
}

/** 3 → "3", 4.5 → "4.5" (deltas arrive rounded to one decimal). */
function magnitude(n) {
  const a = Math.round(Math.abs(n) * 10) / 10;
  return Number.isInteger(a) ? String(a) : a.toFixed(1);
}

/**
 * A "▼/▲ n since <date>" badge for a `{ delta, direction }` pair: `{ arrow,
 * text, tone ('better'|'worse'|'same'), fg }`, or null without a delta or a
 * previous snapshot. Scores are higher-is-better unless told otherwise.
 * @param {{delta: number|null, direction?: string|null}|null} item
 * @param {object|null} previous  the previous snapshot (trendQueries describeSnapshot)
 * @param {{higherIsBetter?: boolean}} [options]
 */
export function trendBadge(item, previous, { higherIsBetter = true } = {}) {
  if (!item || !isNum(item.delta) || !previous) return null;
  const since = sinceOf(previous);
  const suffix = since ? ` since ${since}` : '';
  if (item.delta === 0) return { arrow: '', text: `No change${suffix}`, tone: 'same', fg: TREND_FG.same };
  const up = item.delta > 0;
  const arrow = up ? '▲' : '▼';
  const tone = up === higherIsBetter ? 'better' : 'worse';
  return { arrow, text: `${arrow} ${magnitude(item.delta)}${suffix}`, tone, fg: TREND_FG[tone] };
}

/**
 * Overview health trend: `{ hasTrend, note, since, health: badge|null,
 * subscores: { [key]: badge } }`. Without a previous snapshot `note` is the
 * first-snapshot note and there are no badges.
 * @param {object|null} trend  the trends:health answer
 */
export function healthTrendView(trend) {
  if (!trend?.hasTrend || !trend.previous) return { hasTrend: false, note: TREND_START_NOTE, since: null, health: null, subscores: {}, ownershipMarker: null, boundary: null, scoringMarker: null };
  const note = comparabilityNote(trend.comparability);
  const badgeOf = (item) => (item?.comparable === false ? notComparableBadge(trend.previous, note) : trendBadge(item, trend.previous));
  const subscores = {};
  for (const s of trend.subscores ?? []) {
    const badge = badgeOf(s);
    if (badge) subscores[s.key] = badge;
  }
  return {
    hasTrend: true, note: null, since: sinceOf(trend.previous), health: badgeOf(trend.health), subscores,
    ownershipMarker: ownershipMarker(trend.ownershipRisks, trend.previous),
    boundary: note ? { tip: note } : null,
    scoringMarker: scoringMarker(trend.comparability, trend.previous),
  };
}

/**
 * XLAP-027: the "Scoring method changed" marker for the snapshot where
 * weights_version changed: `{ label, previous, current, tip }`, or null.
 * @param {object|null|undefined} comparability  trendQueries comparability
 * @param {object|null} previous  the previous snapshot
 */
export function scoringMarker(comparability, previous) {
  const change = scoringMethodChange(comparability);
  if (!change) return null;
  const since = sinceOf(previous);
  const tip = `${change.label}: this snapshot is scored with ${change.current}, the previous one${since ? ` (${since})` : ''} with ${change.previous} (${change.previous} → ${change.current}). The jump is not a code change.`;
  return { label: change.label, previous: change.previous, current: change.current, tip };
}

/**
 * DUPACC-006: the reasons of a trend's methodology boundaries (a scoring
 * formula or duplication algorithm change, trendQueries comparability) as
 * one tip, or null when the snapshots are comparable.
 * @param {{comparable: boolean, boundaries: Array<{reason: string}>}|null|undefined} comparability
 */
export function comparabilityNote(comparability) {
  if (comparability?.comparable !== false || !Array.isArray(comparability.boundaries) || comparability.boundaries.length === 0) return null;
  return comparability.boundaries.map((b) => b?.reason ?? 'The scoring method changed between these snapshots.').join(' ');
}

/** A neutral badge for a score across a methodology boundary: never a better / worse arrow. */
function notComparableBadge(previous, note) {
  const since = sinceOf(previous);
  return {
    arrow: '',
    text: `Not comparable${since ? ` since ${since}` : ''}`,
    tone: 'same',
    fg: TREND_FG.same,
    tip: note ?? 'The scoring method changed between these snapshots, so the change is not a code change.',
  };
}

/**
 * OVHS-007 (FR-150): a marker for a health score trend across snapshots whose
 * report_snapshot.ownership_risks differ: `{ tip }` explaining the jump, or
 * null when the setting did not change (or is unknown).
 * @param {{current: boolean, previous: boolean, changed: boolean}|null|undefined} change
 * @param {object|null} previous  the previous snapshot
 */
export function ownershipMarker(change, previous) {
  if (!change?.changed) return null;
  const since = sinceOf(previous);
  const at = since ? ` (${since})` : '';
  const tip = change.current
    ? `Single-owner risks were not counted in the previous snapshot${at} and are counted in this one, so the Ownership / bus factor sub-score is back in the health score.`
    : `Single-owner risks were counted in the previous snapshot${at} and are not counted in this one, so the Ownership / bus factor sub-score left the health score.`;
  return { tip: `${tip} Change it in Repository Settings → Risks.` };
}

/**
 * New and resolved risks versus the previous snapshot: `{ hasTrend, summary,
 * added, resolved }`; the risk rows are passed through (rank, level, title,
 * detail, target…).
 * @param {object|null} changes  the trends:risks answer
 */
export function riskChangeView(changes) {
  if (!changes?.hasTrend || !changes.previous) return { hasTrend: false, summary: null, added: [], resolved: [] };
  const added = changes.newRisks ?? [];
  const resolved = changes.resolvedRisks ?? [];
  const since = sinceOf(changes.previous);
  const suffix = since ? ` since ${since}` : '';
  const base = added.length || resolved.length ? `${added.length} new · ${resolved.length} resolved${suffix}` : `No risk changes${suffix}`;
  // DUPACC-006: duplication risks are not compared across a duplication method change.
  const acrossDuplication = changes.comparability?.comparable === false && (changes.comparability.boundaries ?? []).some((b) => b?.kind === 'duplication');
  const summary = acrossDuplication ? `${base} · duplication risks not compared (method changed)` : base;
  return { hasTrend: true, summary, added, resolved };
}

/**
 * The Complexity Δ cell for a trends:complexity function row (cyclomatic;
 * rising complexity is worse): `{ text, fg, tip }`. "—" with the
 * first-snapshot note without a trend, "new" for a function the previous
 * snapshot did not have.
 * @param {object|null} row
 * @param {object|null} previous
 */
export function complexityDeltaCell(row, previous) {
  if (!row || !previous) return { text: '—', fg: TREND_FG.same, tip: TREND_START_NOTE };
  const since = sinceOf(previous);
  const suffix = since ? ` since ${since}` : '';
  if (row.isNew || !isNum(row.delta)) return { text: 'new', fg: TREND_FG.same, tip: `New${suffix}` };
  const d = row.delta;
  const tip = isNum(row.previousCyclomatic) ? `Cyclomatic ${row.previousCyclomatic} → ${row.previousCyclomatic + d}${suffix}` : null;
  if (d === 0) return { text: '0', fg: TREND_FG.same, tip };
  return { text: (d > 0 ? '+' : '−') + magnitude(d), fg: d > 0 ? TREND_FG.worse : TREND_FG.better, tip };
}

const STATUS_FG = Object.freeze({ red: 'var(--om-danger)', yellow: 'var(--om-warning)', green: 'var(--om-success)', neutral: 'var(--om-text-muted)' });

/**
 * Welcome recent row: what changed at the repo's last analysis, `{ text,
 * tone, fg }` ("1 new critical" in red, new warnings in yellow, otherwise
 * green), or null for a first analysis or no summary.
 * @param {object|null} summary  the trends:change-summary answer
 */
export function changeStatus(summary) {
  if (!summary || typeof summary.label !== 'string' || summary.label === '') return null;
  const n = summary.newRisks ?? {};
  const tone = n.critical > 0 ? 'red' : n.warning > 0 ? 'yellow' : n.info > 0 ? 'neutral' : 'green';
  return { text: summary.label, tone, fg: STATUS_FG[tone] };
}
