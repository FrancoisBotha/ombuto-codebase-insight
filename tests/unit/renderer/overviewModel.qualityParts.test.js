// XLAP-027 (epic 41 §3.6, FR-212): the Overview sub-score breakdown lists the
// quality sub-score's parts with Anti-patterns in place of smells, and the
// Code Quality stat strip says smells are not scored.
import { describe, it, expect } from 'vitest';
import { subscoreRows } from '../../../src/renderer/lib/overviewModel.js';
import { qualityStatCells } from '../../../src/renderer/lib/qualityModel.js';

const QUALITY_DETAIL = {
  parts: { duplication: 90, dead_code: 80, antipatterns: 75, docs_todo: 100, tests: 50 },
  part_weights: { duplication: 0.25, dead_code: 0.15, antipatterns: 0.15, docs_todo: 0.15, tests: 0.3 },
};

describe('Overview quality breakdown (XLAP-027)', () => {
  it('the quality row carries its parts, Anti-patterns instead of smells', () => {
    const [q] = subscoreRows([{ key: 'quality', label: 'Quality', status: 'analysed', score: 70, tone: 'yellow', detail: QUALITY_DETAIL }]);
    expect(q.parts.map((p) => p.label)).toEqual(['Duplication', 'Dead code', 'Anti-patterns', 'TODOs', 'Tests']);
    expect(q.partsText).toBe('Duplication 90 · Dead code 80 · Anti-patterns 75 · TODOs 100 · Tests 50');
    expect(q.partsText).not.toMatch(/smell/i);
  });

  it('an antipatterns part left out reads "not analysed", never 100', () => {
    const detail = { parts: { ...QUALITY_DETAIL.parts, antipatterns: null }, part_weights: {} };
    const [q] = subscoreRows([{ key: 'quality', label: 'Quality', status: 'analysed', score: 70, tone: 'yellow', detail }]);
    expect(q.partsText).toContain('Anti-patterns not analysed');
  });

  it('other sub-scores have no parts', () => {
    const [c] = subscoreRows([{ key: 'complexity', label: 'Complexity', status: 'analysed', score: 70, tone: 'yellow', detail: {} }]);
    expect(c.parts).toEqual([]);
    expect(c.partsText).toBe('');
  });
});

describe('Code Quality stat strip (XLAP-027)', () => {
  it('the Type safety cell lists smells as not scored', () => {
    const cells = qualityStatCells({ smells: { count: 6, bySeverity: { error: 2, warning: 3, info: 1 } } });
    const ts = cells.find((c) => c.k === 'Type safety');
    expect(ts.v).toBe('6');
    expect(ts.sub).toMatch(/not scored/);
  });
});
