// TREND-007 (epic 14 FR-092): the Hotspots and Commit History period selects
// are bound to the analysed history window (raw_snapshot.history_since).
// Periods that start before the window are disabled, and a stale choice is
// clamped back to the whole window.
import { describe, it, expect } from 'vitest';
import {
  PERIOD_OPTIONS, periodOptions, clampPeriod, periodSince, periodLabel,
} from '../../../src/renderer/lib/historyWindowModel.js';
import { HISTORY_RANGE_OPTIONS, historyWindowStart } from '../../../src/shared/history/historyWindow.js';
import { historyWindowStart as workerWindowStart } from '../../../src/worker/stages/extractHistory.js';
import { HISTORY_RANGES, DEFAULT_HISTORY_RANGE } from '../../../src/main/settings/settingsStore.js';

const HEAD = Date.UTC(2026, 9, 15, 12) / 1000; // 15 Oct 2026
const since = (months) => historyWindowStart(HEAD, months);

describe('history window model (TREND-007)', () => {
  it('offers the same ranges as the persisted Settings → Analysis setting', () => {
    expect(HISTORY_RANGE_OPTIONS.map((o) => o.value)).toEqual([...HISTORY_RANGES]);
    expect(HISTORY_RANGE_OPTIONS[0]).toEqual({ value: DEFAULT_HISTORY_RANGE, label: 'All history', months: null });
    expect(PERIOD_OPTIONS.map((o) => o.value)).toEqual([...HISTORY_RANGES]);
  });

  it('computes the window start exactly like the pipeline', () => {
    for (const m of [null, 3, 6, 12, 24]) expect(historyWindowStart(HEAD, m)).toBe(workerWindowStart(HEAD, m));
  });

  it('enables every period with full history (history_since NULL)', () => {
    const opts = periodOptions({ historySince: null, headCommittedAt: HEAD });
    expect(opts.map((o) => o.value)).toEqual(['all', '24', '12', '6', '3']);
    expect(opts.every((o) => !o.disabled)).toBe(true);
    expect(opts[0].label).toBe('All history');
  });

  it('disables periods older than history_since and labels the whole window by its start', () => {
    const opts = periodOptions({ historySince: since(6), headCommittedAt: HEAD });
    const byValue = Object.fromEntries(opts.map((o) => [o.value, o]));
    expect(byValue['24'].disabled).toBe(true);
    expect(byValue['12'].disabled).toBe(true);
    expect(byValue['6'].disabled).toBe(false);
    expect(byValue['3'].disabled).toBe(false);
    expect(byValue['24'].title).toMatch(/history window/i);
    expect(byValue.all.disabled).toBe(false);
    expect(byValue.all.label).toMatch(/^Since /);
    expect(byValue.all.label).toContain('2026');
  });

  it('disables every bounded period when the commit time is unknown', () => {
    const opts = periodOptions({ historySince: null, headCommittedAt: null });
    expect(opts.filter((o) => !o.disabled).map((o) => o.value)).toEqual(['all']);
  });

  it('clamps a period outside the window back to the whole window', () => {
    const opts = periodOptions({ historySince: since(6), headCommittedAt: HEAD });
    expect(clampPeriod('24', opts)).toBe('all');
    expect(clampPeriod('3', opts)).toBe('3');
    expect(clampPeriod('bogus', opts)).toBe('all');
    expect(clampPeriod(undefined, opts)).toBe('all');
  });

  it('turns a period into the since time sent to the queries (null = the whole window)', () => {
    expect(periodSince('all', HEAD)).toBeNull();
    expect(periodSince('3', HEAD)).toBe(since(3));
    expect(periodSince('12', null)).toBeNull();
  });

  it('labels a period for subtitles', () => {
    const opts = periodOptions({ historySince: null, headCommittedAt: HEAD });
    expect(periodLabel('all', opts)).toBe('all history');
    expect(periodLabel('12', opts)).toBe('last 12 months');
  });
});
