// The Hotspots and Commit History period selects (epic 14 FR-092, TREND-007).
// Both are bound to the analysed history window: history:status reports
// raw_snapshot.history_since (null = full history) and HEAD's commit time.
// A period is the last N months back from HEAD's commit time, the same
// calendar arithmetic as the pipeline's window (src/shared/history/
// historyWindow.js). Periods that start before the window are disabled — the
// analysis has no commits there — and a stale choice is clamped back to the
// whole window ('all').
import { HISTORY_RANGE_OPTIONS, historyWindowStart } from '../../shared/history/historyWindow.js';

/** The period choices: the whole window plus the bounded ranges. */
export const PERIOD_OPTIONS = HISTORY_RANGE_OPTIONS;

const fmtDate = (seconds) =>
  new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const OUTSIDE = 'Older than the analysed history window. Widen it in Settings → Analysis and re-analyse.';

/**
 * Options for a period select. 'all' is the whole analysed window: "All
 * history", or "Since <date>" when the window is bounded.
 * @param {{historySince?: number|null, headCommittedAt?: number|null}} [window]
 * @returns {Array<{value: string, label: string, disabled: boolean, title: string, since: number|null}>}
 */
export function periodOptions({ historySince = null, headCommittedAt = null } = {}) {
  const bounded = Number.isFinite(historySince);
  return PERIOD_OPTIONS.map((o) => {
    if (o.months === null) {
      return {
        value: o.value,
        label: bounded ? `Since ${fmtDate(historySince)}` : o.label,
        disabled: false,
        title: bounded ? 'The whole analysed history window' : 'Every commit in the analysed history',
        since: null,
      };
    }
    const since = historyWindowStart(headCommittedAt, o.months);
    const disabled = since === null || (bounded && since < historySince);
    return {
      value: o.value,
      label: o.label,
      disabled,
      title: since === null ? 'Not available until the commit has been analysed' : disabled ? OUTSIDE : `Commits since ${fmtDate(since)}`,
      since,
    };
  });
}

/** `value` when it is an enabled option, else the whole window ('all'). */
export function clampPeriod(value, options) {
  return options.some((o) => o.value === value && !o.disabled) ? value : 'all';
}

/** Unix seconds a period starts at (sent to the queries as `since`), or null for the whole window. */
export function periodSince(value, headCommittedAt) {
  const o = PERIOD_OPTIONS.find((x) => x.value === value);
  return o ? historyWindowStart(headCommittedAt, o.months) : null;
}

/** Lower-case period label for subtitles and units ("all history", "last 12 months", "since 3 Mar 2026"). */
export function periodLabel(value, options) {
  const o = options.find((x) => x.value === value) ?? options[0];
  if (!o) return 'all history';
  return o.label.charAt(0).toLowerCase() + o.label.slice(1);
}
