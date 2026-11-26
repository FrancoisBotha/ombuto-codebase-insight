// DUPACC-006: the Overview trend view-model across a methodology boundary
// (a duplication algorithm or scoring formula change). A non-comparable score
// gets a neutral "Not comparable" badge with the boundary's reason, never a
// green/red ▲/▼; risk changes say that duplication risks were left out.
import { describe, it, expect } from 'vitest';
import { TREND_FG, healthTrendView, riskChangeView, comparabilityNote } from '../../../src/renderer/lib/trendModel.js';

const OCT10 = Date.UTC(2025, 9, 10, 12) / 1000;
const PREV = { commitSha: 'b'.repeat(40), shortSha: 'bbbbbbb', branch: 'main', committedAt: OCT10 - 3600, analysedAt: OCT10, healthScore: 50 };
const BOUNDARY = {
  comparable: false,
  boundaries: [{ kind: 'duplication', previous: 'legacy', current: 'duplication-v1', reason: 'Duplication was measured with a different method (legacy → duplication-v1).' }],
};

describe('trendModel · comparability boundary (DUPACC-006)', () => {
  const trend = {
    hasTrend: true,
    previous: PREV,
    health: { current: 70, previous: 50, delta: null, direction: null, comparable: false },
    subscores: [
      { key: 'quality', label: 'Quality', current: 90, previous: 40, delta: null, direction: null, comparable: false },
      { key: 'complexity', label: 'Complexity', current: 75, previous: 70, delta: 5, direction: 'up', comparable: true },
    ],
    ownershipRisks: null,
    comparability: BOUNDARY,
  };

  it('non-comparable scores get a neutral Not comparable badge with the reason', () => {
    const v = healthTrendView(trend);
    for (const badge of [v.health, v.subscores.quality]) {
      expect(badge).toMatchObject({ arrow: '', tone: 'same', fg: TREND_FG.same });
      expect(badge.text).toMatch(/^Not comparable/);
      expect(badge.tip).toContain('Duplication was measured with a different method');
    }
    expect(v.subscores.complexity.text).toBe('▲ 5 since 10 Oct');
    expect(v.boundary).toMatchObject({ tip: expect.stringContaining('legacy → duplication-v1') });
  });

  it('a comparable trend has no boundary', () => {
    const v = healthTrendView({ ...trend, health: { delta: 2, direction: 'up', comparable: true }, subscores: [], comparability: { comparable: true, boundaries: [] } });
    expect(v.boundary).toBeNull();
    expect(v.health.text).toBe('▲ 2 since 10 Oct');
  });

  it('risk changes mention left-out duplication risks', () => {
    const v = riskChangeView({ hasTrend: true, previous: PREV, newRisks: [], resolvedRisks: [], comparability: { ...BOUNDARY, excludedRisks: { new: 1, resolved: 2 } } });
    expect(v.summary).toMatch(/duplication risks (are )?not compared/i);
    expect(comparabilityNote(BOUNDARY)).toContain('Duplication was measured with a different method');
    expect(comparabilityNote({ comparable: true, boundaries: [] })).toBeNull();
  });
});
