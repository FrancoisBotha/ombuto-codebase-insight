// The git history range (epic 14 FR-092), shared by the pipeline, main and the
// renderer. A range is full history ('all') or the last N calendar months
// measured back from the analysed commit's commit time. The pipeline records
// the window start in raw_snapshot.history_since (NULL = full history); the
// Hotspots and Commit History period selects use the same arithmetic, so a
// period is "inside the window" exactly when its start is not before it.

/**
 * The range choices, in Settings → Analysis order. The values match
 * HISTORY_RANGES in src/main/settings/settingsStore.js.
 */
export const HISTORY_RANGE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'all', label: 'All history', months: null }),
  Object.freeze({ value: '24', label: 'Last 2 years', months: 24 }),
  Object.freeze({ value: '12', label: 'Last 12 months', months: 12 }),
  Object.freeze({ value: '6', label: 'Last 6 months', months: 6 }),
  Object.freeze({ value: '3', label: 'Last 3 months', months: 3 }),
]);

/**
 * Unix seconds of the window start: `months` calendar months before
 * `committedAt` (same time of day; the day clamped to the target month's
 * length), or null for full history or an unknown commit time.
 * @param {number|null} committedAt  unix seconds
 * @param {number|null} [months]
 * @returns {number|null}
 */
export function historyWindowStart(committedAt, months) {
  if (months === null || months === undefined || !Number.isFinite(committedAt)) return null;
  const d = new Date(committedAt * 1000);
  const target = new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()),
  );
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return Math.floor(target.getTime() / 1000);
}
