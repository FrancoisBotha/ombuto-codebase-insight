// XLAP-027 (epic 41 §3.6, FR-212): a trend across a weights_version change
// carries a "Scoring method changed" marker, so the jump is not read as the
// code getting better or worse. A duplication-only boundary has no marker.
import { describe, it, expect } from 'vitest';
import { healthTrendView } from '../../../src/renderer/lib/trendModel.js';

const OCT10 = Date.UTC(2025, 9, 10, 12) / 1000;
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', analysedAt: OCT10, committedAt: OCT10 };

const trend = (boundaries) => ({
  hasTrend: true,
  previous: PREV,
  comparability: { comparable: boundaries.length === 0, boundaries },
  health: { current: 80, previous: 70, delta: boundaries.length ? null : 10, direction: null, comparable: boundaries.length === 0 },
  subscores: [],
});

describe('healthTrendView scoring method marker (XLAP-027)', () => {
  it('marks the snapshot where weights_version changed', () => {
    const v = healthTrendView(trend([{ kind: 'weights', previous: 'provisional-7', current: 'provisional-8', reason: 'The health score formula changed.' }]));
    expect(v.scoringMarker).toMatchObject({ label: 'Scoring method changed', previous: 'provisional-7', current: 'provisional-8' });
    expect(v.scoringMarker.tip).toContain('provisional-7 → provisional-8');
    expect(v.scoringMarker.tip).toContain('10 Oct');
    expect(v.health.tone).toBe('same');
  });

  it('no marker without a weights change', () => {
    expect(healthTrendView(trend([])).scoringMarker).toBeNull();
    expect(healthTrendView(trend([{ kind: 'duplication', previous: 'legacy', current: 'v2', reason: 'r' }])).scoringMarker).toBeNull();
  });

  it('no marker without a previous snapshot', () => {
    expect(healthTrendView({ hasTrend: false, previous: null }).scoringMarker).toBeNull();
  });
});
