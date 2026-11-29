// The provisional health-score module (OVHS-001, FR-030): weight constants,
// WEIGHTS_VERSION, the pure sub-score formulas and the renormalised combine.
import { describe, it, expect } from 'vitest';
import {
  WEIGHTS,
  WEIGHTS_VERSION,
  churnConcentrationScore,
  combineHealthScore,
  complexityScore,
  ownershipBusFactorScore,
  qualityScore,
  QUALITY_LIMITS,
  QUALITY_PARTS,
  SMELL_POINTS,
} from '../../../../src/shared/report/healthScore.js';

describe('healthScore · constants', () => {
  it("exports WEIGHTS_VERSION = 'provisional-11' (SCORE-003: churn concentration is information only)", () => {
    expect(WEIGHTS_VERSION).toBe('provisional-11');
  });

  it('weights complexity, ownership, structure, quality, dependencies and secrets equally; churn concentration 0 (SCORE-003)', () => {
    expect(Object.keys(WEIGHTS).sort()).toEqual(['churn_concentration', 'complexity', 'dependencies', 'ownership', 'quality', 'secrets', 'structure']);
    expect(WEIGHTS.churn_concentration).toBe(0);
    const values = Object.entries(WEIGHTS).filter(([k]) => k !== 'churn_concentration').map(([, w]) => w);
    expect(new Set(values).size).toBe(1);
    expect(values[0]).toBeGreaterThan(0);
  });
});

describe('healthScore · sub-score formulas (0..100)', () => {
  it('complexity: 100 when every function is low/moderate, 0 when every function is very high, null without functions', () => {
    const band = (functions, lines = functions * 10) => ({ functions, lines });
    expect(complexityScore({ low: band(4), moderate: band(2), high: band(0), very_high: band(0) }).score).toBe(100);
    expect(complexityScore({ low: band(0), moderate: band(0), high: band(0), very_high: band(3) }).score).toBe(0);
    const mixed = complexityScore({ low: band(2), moderate: band(0), high: band(2), very_high: band(0) }).score;
    expect(mixed).toBeGreaterThan(0);
    expect(mixed).toBeLessThan(100);
    expect(complexityScore({ low: band(0), moderate: band(0), high: band(0), very_high: band(0) })).toBeNull();
  });

  it('churn concentration: lower when churn sits in few files, null without churn data', () => {
    const even = churnConcentrationScore(Array.from({ length: 20 }, () => 5)).score;
    const skewed = churnConcentrationScore([100, 100, ...Array.from({ length: 18 }, () => 1)]).score;
    expect(even).toBe(100);
    expect(skewed).toBeLessThan(even);
    expect(skewed).toBeGreaterThanOrEqual(0);
    expect(churnConcentrationScore([])).toBeNull();
  });

  it('ownership: higher with higher bus factor (LOC-weighted), null without blame data', () => {
    const solo = ownershipBusFactorScore([{ busFactor: 1, loc: 10 }]).score;
    const shared = ownershipBusFactorScore([{ busFactor: 3, loc: 10 }]).score;
    expect(shared).toBe(100);
    expect(solo).toBeLessThan(shared);
    expect(solo).toBeGreaterThanOrEqual(0);
    expect(ownershipBusFactorScore([])).toBeNull();
  });

  it('every formula returns a JSON-serialisable detail of its inputs', () => {
    for (const r of [
      complexityScore({ low: { functions: 1, lines: 5 }, high: { functions: 1, lines: 12 } }),
      churnConcentrationScore([3, 1]),
      ownershipBusFactorScore([{ busFactor: 2, loc: 5 }]),
    ]) {
      expect(r.score).toBeGreaterThanOrEqual(0);
      expect(r.score).toBeLessThanOrEqual(100);
      expect(JSON.parse(JSON.stringify(r.detail))).toEqual(r.detail);
    }
  });
});

describe('healthScore · combineHealthScore', () => {
  it('is the weighted mean and renormalises weights over the sub-scores present', () => {
    const all = combineHealthScore(
      [
        { key: 'complexity', score: 90 },
        { key: 'structure', score: 60 },
        { key: 'ownership', score: 30 },
      ],
      WEIGHTS,
    );
    expect(all.healthScore).toBe(60);
    expect(all.weights.complexity).toBeCloseTo(1 / 3);

    const two = combineHealthScore(
      [
        { key: 'complexity', score: 90 },
        { key: 'ownership', score: 30 },
      ],
      WEIGHTS,
    );
    expect(two.healthScore).toBe(60);
    expect(two.weights).toEqual({ complexity: 0.5, ownership: 0.5 });
  });

  it('uses the weights it is given', () => {
    const r = combineHealthScore(
      [
        { key: 'complexity', score: 100 },
        { key: 'ownership', score: 0 },
      ],
      { complexity: 3, ownership: 1 },
    );
    expect(r.healthScore).toBe(75);
  });

  it('returns null with no sub-scores, and throws for a sub-score without a weight', () => {
    expect(combineHealthScore([], WEIGHTS).healthScore).toBeNull();
    expect(() => combineHealthScore([{ key: 'mystery', score: 50 }], WEIGHTS)).toThrow(/weight/);
  });
});

describe('healthScore · quality dead_code part (DEADC-012)', () => {
  const base = { sourceFiles: 10, testFiles: 5, untestedFiles: 5, sourceLoc: 1000, deadCode: 2 };

  it('scores confident findings only; varying only the uncertain counts leaves the score unchanged', () => {
    const plain = qualityScore(base);
    for (const uncertain of [
      { deadCodePossibleDynamicUse: 40 },
      { deadCodeTestOnlyUse: 40 },
      { deadCodePossibleDynamicUse: 7, deadCodeTestOnlyUse: 900 },
    ]) {
      const r = qualityScore({ ...base, ...uncertain });
      expect(r.score).toBe(plain.score);
      expect(r.detail.parts).toEqual(plain.detail.parts);
      expect(r.detail.dead_code).toBe(2);
    }
    expect(qualityScore({ ...base, deadCode: 4 }).score).toBeLessThan(plain.score);
  });

  it('records the uncertain counts in the detail, unscored', () => {
    const r = qualityScore({ ...base, deadCodePossibleDynamicUse: 3, deadCodeTestOnlyUse: 4 });
    expect(r.detail).toMatchObject({ dead_code: 2, dead_code_possible_dynamic_use: 3, dead_code_test_only_use: 4 });
    expect(qualityScore(base).detail).toMatchObject({ dead_code_possible_dynamic_use: 0, dead_code_test_only_use: 0 });
  });
});

describe('healthScore · quality antipatterns part (XLAP-026, FR-212)', () => {
  const base = { sourceFiles: 10, testFiles: 10, untestedFiles: 0, sourceLoc: 1000 };
  const partOf = (rate, limit) => Math.round(10 * Math.min(100, Math.max(0, 100 * (1 - rate / limit)))) / 10;

  it('QUALITY_PARTS has antipatterns at 0.15 instead of smells; the limit is renamed', () => {
    expect(QUALITY_PARTS).toEqual({ duplication: 0.25, dead_code: 0.15, antipatterns: 0.15, docs_todo: 0.15, tests: 0.3 });
    expect(QUALITY_PARTS).not.toHaveProperty('smells');
    expect(QUALITY_LIMITS.antipatterns).toBe(2);
    expect(QUALITY_LIMITS).not.toHaveProperty('smells');
  });

  it('scores SMELL_POINTS per distinct (path, rule) pair over source files, against QUALITY_LIMITS.antipatterns', () => {
    const r = qualityScore({ ...base, antipatterns: { error: 1, warning: 2 }, antipatternFindings: 9 });
    const points = SMELL_POINTS.error + 2 * SMELL_POINTS.warning;
    expect(r.detail.parts.antipatterns).toBe(partOf(points / 10, QUALITY_LIMITS.antipatterns));
    expect(r.detail.parts).not.toHaveProperty('smells');
    expect(r.detail).toMatchObject({
      antipatterns: { error: 1, warning: 2 },
      antipattern_pairs: 3,
      antipattern_findings: 9,
      antipattern_counting: 'per_file_rule',
    });
    // No duplication analysis in `base`: the other four parts are renormalised.
    expect(r.detail.part_weights).toEqual({ dead_code: 0.2, antipatterns: 0.2, docs_todo: 0.2, tests: 0.4 });
    expect(qualityScore({ ...base, antipatterns: {} }).detail.parts.antipatterns).toBe(100);
  });

  it('is null and left out, with the other weights renormalised, when no rule × language is at default', () => {
    for (const input of [{ ...base }, { ...base, antipatterns: null }]) {
      const r = qualityScore(input);
      expect(r.detail.parts.antipatterns).toBeNull();
      expect(r.detail.antipatterns).toBeNull();
      expect(r.detail.part_weights).not.toHaveProperty('antipatterns');
      const others = Object.entries(QUALITY_PARTS).filter(([k]) => k !== 'antipatterns' && k !== 'duplication');
      const total = others.reduce((n, [, w]) => n + w, 0);
      for (const [k, w] of others) expect(r.detail.part_weights[k]).toBeCloseTo(w / total, 3);
      // no evidence is not a perfect score: the other parts alone decide it
      expect(r.score).toBe(100);
    }
    const bad = qualityScore({ ...base, deadCode: 5 });
    expect(bad.detail.parts.antipatterns).toBeNull();
    expect(bad.score).toBeLessThan(100);
  });

  it('smells are no longer a score input; they stay in the detail, unscored', () => {
    const plain = qualityScore({ ...base, antipatterns: { warning: 1 } });
    const smelly = qualityScore({ ...base, antipatterns: { warning: 1 }, smells: { error: 50 }, smellOccurrences: { error: 400 } });
    expect(smelly.score).toBe(plain.score);
    expect(smelly.detail.parts).toEqual(plain.detail.parts);
    expect(smelly.detail).toMatchObject({ smells: { error: 50, warning: 0, info: 0 }, smell_pairs: 50, smell_counting: 'not_scored' });
  });
});
