// SCORE-002 (epic 50, FR-244): the complexity sub-score is weighted by
// function length, so it answers "how much of the code lives in complex
// functions": 100 × Σ(BAND_CREDIT[band] × lines) / Σ lines.
import { describe, it, expect } from 'vitest';
import { BAND_CREDIT, WEIGHTS_VERSION, complexityScore } from '../../../../src/shared/report/healthScore.js';

describe('complexityScore weighted by function length (SCORE-002)', () => {
  it('is 100 × Σ(BAND_CREDIT[band] × lines) / Σ lines', () => {
    const bands = {
      low: { functions: 3, lines: 30 },
      moderate: { functions: 1, lines: 20 },
      high: { functions: 1, lines: 40 },
      very_high: { functions: 1, lines: 10 },
    };
    const expected = (100 * (30 * BAND_CREDIT.low + 20 * BAND_CREDIT.moderate + 40 * BAND_CREDIT.high + 10 * BAND_CREDIT.very_high)) / 100;
    expect(complexityScore(bands).score).toBe(Math.round(expected * 10) / 10);
    expect(complexityScore(bands).score).toBe(70);
  });

  it('100 ten-line low functions and one 700-line very_high function score about 59, not 99', () => {
    const r = complexityScore({ low: { functions: 100, lines: 1000 }, very_high: { functions: 1, lines: 700 } });
    expect(r.score).toBeCloseTo(58.8, 1);
    expect(Math.round(r.score)).toBe(59);
  });

  it('a long function counts more than a short one in the same band mix', () => {
    const shortHigh = complexityScore({ low: { functions: 1, lines: 50 }, high: { functions: 1, lines: 10 } }).score;
    const longHigh = complexityScore({ low: { functions: 1, lines: 10 }, high: { functions: 1, lines: 50 } }).score;
    expect(shortHigh).toBeGreaterThan(longHigh);
  });

  it('keeps functions and the per-band counts and adds lines and lines_by_band', () => {
    const { detail } = complexityScore({ low: { functions: 2, lines: 12 }, high: { functions: 1, lines: 8 } });
    expect(detail).toMatchObject({
      functions: 3,
      low: 2,
      moderate: 0,
      high: 1,
      very_high: 0,
      lines: 20,
      lines_by_band: { low: 12, moderate: 0, high: 8, very_high: 0 },
      band_credit: { ...BAND_CREDIT },
    });
    expect(JSON.parse(JSON.stringify(detail))).toEqual(detail);
  });

  it('no functions gives null (not analysed)', () => {
    expect(complexityScore({})).toBeNull();
    expect(complexityScore(null)).toBeNull();
    expect(complexityScore({ low: { functions: 0, lines: 0 } })).toBeNull();
  });

  it('bumps WEIGHTS_VERSION past provisional-9 (provisional-10; SCORE-003 then bumped it to provisional-11)', () => {
    expect(WEIGHTS_VERSION).toBe('provisional-11');
  });
});
