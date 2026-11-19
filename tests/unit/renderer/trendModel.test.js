// Pure view-model for the epic 14 trends (FR-089, FR-090, TREND-006): the
// "▼/▲ n since <date>" badges and their green / red tones, the trend card's
// first-snapshot note, the new / resolved risk lists, the Complexity Δ cell
// and the Welcome change status.
import { describe, it, expect } from 'vitest';
import {
  TREND_START_NOTE, TREND_FG, formatSinceDate, trendBadge, healthTrendView, riskChangeView,
  complexityDeltaCell, changeStatus,
} from '../../../src/renderer/lib/trendModel.js';

// 10 Oct 2025, noon UTC: the same calendar day in every timezone the tests run in.
const OCT10 = Date.UTC(2025, 9, 10, 12) / 1000;
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', branch: 'main', committedAt: OCT10 - 3600, analysedAt: OCT10, healthScore: 70 };

describe('formatSinceDate', () => {
  it('formats seconds as "10 Oct"', () => {
    expect(formatSinceDate(OCT10)).toBe('10 Oct');
  });
  it('is null without a timestamp', () => {
    expect(formatSinceDate(null)).toBeNull();
  });
});

describe('trendBadge (higher is better)', () => {
  it('a fall is ▼ n since <date>, red (worse)', () => {
    const b = trendBadge({ delta: -3, direction: 'down' }, PREV);
    expect(b.arrow).toBe('▼');
    expect(b.text).toBe('▼ 3 since 10 Oct');
    expect(b.tone).toBe('worse');
    expect(b.fg).toBe(TREND_FG.worse);
    expect(TREND_FG.worse).toBe('var(--om-danger)');
  });

  it('a rise is ▲ n since <date>, green (better)', () => {
    const b = trendBadge({ delta: 4.5, direction: 'up' }, PREV);
    expect(b.text).toBe('▲ 4.5 since 10 Oct');
    expect(b.tone).toBe('better');
    expect(b.fg).toBe('var(--om-success)');
  });

  it('no change is neutral with no arrow', () => {
    const b = trendBadge({ delta: 0, direction: 'same' }, PREV);
    expect(b.arrow).toBe('');
    expect(b.text).toBe('No change since 10 Oct');
    expect(b.tone).toBe('same');
    expect(b.fg).toBe('var(--om-text-muted)');
  });

  it('is null when a side is missing (no delta) or there is no previous snapshot', () => {
    expect(trendBadge({ delta: null, direction: null }, PREV)).toBeNull();
    expect(trendBadge(null, PREV)).toBeNull();
    expect(trendBadge({ delta: 2, direction: 'up' }, null)).toBeNull();
  });

  it('can invert the meaning of up (lower is better)', () => {
    const b = trendBadge({ delta: 2, direction: 'up' }, PREV, { higherIsBetter: false });
    expect(b.text).toBe('▲ 2 since 10 Oct');
    expect(b.tone).toBe('worse');
  });
});

describe('healthTrendView', () => {
  it('without a previous snapshot shows the first-snapshot note and no badges', () => {
    const v = healthTrendView({ commitSha: 'a', hasTrend: false, previous: null, health: null, subscores: [] });
    expect(v.hasTrend).toBe(false);
    expect(v.note).toBe(TREND_START_NOTE);
    expect(TREND_START_NOTE).toMatch(/Trends start from the first analysed snapshot/);
    expect(TREND_START_NOTE).toMatch(/not back-filled/);
    expect(v.health).toBeNull();
    expect(v.subscores).toEqual({});
  });

  it('treats a missing answer like a first snapshot', () => {
    expect(healthTrendView(null).hasTrend).toBe(false);
  });

  it('maps the health score and each sub-score to a badge keyed by sub-score', () => {
    const v = healthTrendView({
      commitSha: 'a', hasTrend: true, previous: PREV,
      health: { current: 66, previous: 69, delta: -3, direction: 'down' },
      subscores: [
        { key: 'maintainability', label: 'Maintainability', current: 74, previous: 70, delta: 4, direction: 'up' },
        { key: 'knowledge_spread', label: 'Knowledge spread', current: 58, previous: 58, delta: 0, direction: 'same' },
        { key: 'secrets', label: 'Secrets', current: 90, previous: null, delta: null, direction: null },
      ],
    });
    expect(v.hasTrend).toBe(true);
    expect(v.since).toBe('10 Oct');
    expect(v.health.text).toBe('▼ 3 since 10 Oct');
    expect(v.health.tone).toBe('worse');
    expect(v.subscores.maintainability.text).toBe('▲ 4 since 10 Oct');
    expect(v.subscores.maintainability.tone).toBe('better');
    expect(v.subscores.knowledge_spread.tone).toBe('same');
    expect(v.subscores.secrets).toBeUndefined();
  });
});

describe('riskChangeView', () => {
  const risk = (rank, level, title) => ({ rank, category: 'complexity', severity: level, level, title, detail: 'd', targetKind: 'file', targetRef: `f${rank}.js` });

  it('lists new and resolved risks with a summary', () => {
    const v = riskChangeView({
      hasTrend: true, previous: PREV,
      newRisks: [risk(1, 'critical', 'Complex code in f1.js'), risk(4, 'warning', 'Single owner')],
      resolvedRisks: [risk(2, 'info', 'Old risk')],
      counts: { new: { critical: 1, warning: 1, info: 0, total: 2 }, resolved: { critical: 0, warning: 0, info: 1, total: 1 } },
    });
    expect(v.hasTrend).toBe(true);
    expect(v.summary).toBe('2 new · 1 resolved since 10 Oct');
    expect(v.added.map((r) => r.title)).toEqual(['Complex code in f1.js', 'Single owner']);
    expect(v.added[0].level).toBe('critical');
    expect(v.resolved.map((r) => r.title)).toEqual(['Old risk']);
  });

  it('says so when nothing changed, and has no lists without a trend', () => {
    const same = riskChangeView({ hasTrend: true, previous: PREV, newRisks: [], resolvedRisks: [], counts: {} });
    expect(same.summary).toBe('No risk changes since 10 Oct');
    const none = riskChangeView({ hasTrend: false, previous: null, newRisks: [], resolvedRisks: [] });
    expect(none.hasTrend).toBe(false);
    expect(none.added).toEqual([]);
    expect(none.resolved).toEqual([]);
  });
});

describe('complexityDeltaCell (complexity rising is worse)', () => {
  it('a rise is +n in red', () => {
    const c = complexityDeltaCell({ delta: 3, isNew: false, previousCyclomatic: 9 }, PREV);
    expect(c.text).toBe('+3');
    expect(c.fg).toBe(TREND_FG.worse);
    expect(c.tip).toBe('Cyclomatic 9 → 12 since 10 Oct');
  });
  it('a fall is −n in green', () => {
    const c = complexityDeltaCell({ delta: -2, isNew: false, previousCyclomatic: 7 }, PREV);
    expect(c.text).toBe('−2');
    expect(c.fg).toBe(TREND_FG.better);
  });
  it('no change is 0, muted', () => {
    expect(complexityDeltaCell({ delta: 0, isNew: false, previousCyclomatic: 4 }, PREV).text).toBe('0');
  });
  it('a function the previous snapshot did not have is "new"', () => {
    const c = complexityDeltaCell({ delta: null, isNew: true }, PREV);
    expect(c.text).toBe('new');
    expect(c.tip).toBe('New since 10 Oct');
  });
  it('without a trend is "—" with the first-snapshot note', () => {
    const c = complexityDeltaCell(null, null);
    expect(c.text).toBe('—');
    expect(c.tip).toBe(TREND_START_NOTE);
  });
});

describe('changeStatus (Welcome recent rows)', () => {
  const summary = (label, newRisks, extra = {}) => ({
    commitSha: 'a', analysedAt: OCT10, hasTrend: true, previous: PREV, healthScore: 66, healthDelta: -3,
    newRisks: { critical: 0, warning: 0, info: 0, total: 0, ...newRisks }, resolvedRisks: { critical: 0, warning: 0, info: 0, total: 0 }, label, ...extra,
  });

  it('shows the label, red for a new critical', () => {
    const s = changeStatus(summary('1 new critical', { critical: 1, total: 1 }));
    expect(s.text).toBe('1 new critical');
    expect(s.tone).toBe('red');
    expect(s.fg).toBe('var(--om-danger)');
  });
  it('yellow for new warnings, green when nothing new', () => {
    expect(changeStatus(summary('2 new warnings', { warning: 2, total: 2 })).tone).toBe('yellow');
    expect(changeStatus(summary('No new risks', {})).tone).toBe('green');
    expect(changeStatus(summary('1 resolved', {})).tone).toBe('green');
  });
  it('is null for a first analysis (no label) or no summary', () => {
    expect(changeStatus(summary(null, {}, { hasTrend: false }))).toBeNull();
    expect(changeStatus(null)).toBeNull();
  });
});
