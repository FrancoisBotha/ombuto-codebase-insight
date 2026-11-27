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
} from '../../../../src/shared/report/healthScore.js';

describe('healthScore · constants', () => {
  it("exports WEIGHTS_VERSION = 'provisional-7' (TSAFE-005: smells once per file and rule)", () => {
    expect(WEIGHTS_VERSION).toBe('provisional-7');
  });

  it('weights complexity, churn concentration, ownership, structure, quality, dependencies and secrets equally', () => {
    expect(Object.keys(WEIGHTS).sort()).toEqual(['churn_concentration', 'complexity', 'dependencies', 'ownership', 'quality', 'secrets', 'structure']);
    const values = Object.values(WEIGHTS);
    expect(new Set(values).size).toBe(1);
    expect(values[0]).toBeGreaterThan(0);
  });
});

describe('healthScore · sub-score formulas (0..100)', () => {
  it('complexity: 100 when every function is low/moderate, 0 when every function is very high, null without functions', () => {
    expect(complexityScore({ low: 4, moderate: 2, high: 0, very_high: 0 }).score).toBe(100);
    expect(complexityScore({ low: 0, moderate: 0, high: 0, very_high: 3 }).score).toBe(0);
    const mixed = complexityScore({ low: 2, moderate: 0, high: 2, very_high: 0 }).score;
    expect(mixed).toBeGreaterThan(0);
    expect(mixed).toBeLessThan(100);
    expect(complexityScore({ low: 0, moderate: 0, high: 0, very_high: 0 })).toBeNull();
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
      complexityScore({ low: 1, moderate: 0, high: 1, very_high: 0 }),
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
        { key: 'churn_concentration', score: 60 },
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
