// Files heat gutter (FR-016): per-line heat derived from a file's functions'
// cyclomatic complexity, and the colour/width of the gutter bar.
import { describe, it, expect } from 'vitest';
import { cyclomaticHeat, lineHeatFn, heatBarStyle, DEFAULT_HEAT_THRESHOLDS } from '../../../src/renderer/lib/complexityHeat.js';
import { HEAT, ramp } from '../../../src/renderer/lib/color.js';

const fn = (name, startLine, endLine, cyclomatic) => ({ name, startLine, endLine, cyclomatic });

describe('cyclomaticHeat', () => {
  it('is 0 for no complexity and rises monotonically to 1', () => {
    expect(cyclomaticHeat(0)).toBe(0);
    expect(cyclomaticHeat(null)).toBe(0);
    const values = [1, 2, 5, 10, 11, 15, 20, 21, 40, 400].map((cc) => cyclomaticHeat(cc));
    for (let i = 1; i < values.length; i++) expect(values[i]).toBeGreaterThanOrEqual(values[i - 1]);
    expect(values[0]).toBeGreaterThan(0);
    expect(values.at(-1)).toBe(1);
  });

  it('crosses the warn and critical thresholds at fixed points', () => {
    const th = { warn: 10, critical: 20 };
    expect(cyclomaticHeat(10, th)).toBeCloseTo(0.5, 5);
    expect(cyclomaticHeat(20, th)).toBeCloseTo(0.85, 5);
    // Same shape under the 15/30 pair.
    expect(cyclomaticHeat(15, { warn: 15, critical: 30 })).toBeCloseTo(0.5, 5);
    expect(cyclomaticHeat(30, { warn: 15, critical: 30 })).toBeCloseTo(0.85, 5);
    expect(DEFAULT_HEAT_THRESHOLDS).toEqual({ warn: 10, critical: 20 });
  });
});

describe('lineHeatFn', () => {
  it('colours every line of a function from its cyclomatic complexity, and nothing outside', () => {
    const heat = lineHeatFn([fn('a', 3, 6, 12), fn('b', 10, 12, 2)]);
    expect(heat(1)).toBe(0);
    expect(heat(2)).toBe(0);
    for (const n of [3, 4, 5, 6]) expect(heat(n)).toBeCloseTo(cyclomaticHeat(12), 10);
    expect(heat(7)).toBe(0);
    for (const n of [10, 11, 12]) expect(heat(n)).toBeCloseTo(cyclomaticHeat(2), 10);
    expect(heat(13)).toBe(0);
    expect(heat(0)).toBe(0);
    expect(heat(-4)).toBe(0);
    expect(heat(9999)).toBe(0);
  });

  it('lets the innermost (nested) function win on shared lines', () => {
    const heat = lineHeatFn([fn('outer', 1, 20, 3), fn('inner', 5, 8, 25)]);
    expect(heat(4)).toBeCloseTo(cyclomaticHeat(3), 10);
    expect(heat(6)).toBeCloseTo(cyclomaticHeat(25), 10);
    expect(heat(9)).toBeCloseTo(cyclomaticHeat(3), 10);
  });

  it('is all zero with no functions or bad input', () => {
    expect(lineHeatFn([])(1)).toBe(0);
    expect(lineHeatFn(null)(1)).toBe(0);
    expect(lineHeatFn([{ name: 'x', startLine: null, endLine: null, cyclomatic: 9 }])(1)).toBe(0);
  });

  it('uses the given thresholds', () => {
    const loose = lineHeatFn([fn('a', 1, 1, 15)], { warn: 15, critical: 30 });
    const strict = lineHeatFn([fn('a', 1, 1, 15)], { warn: 10, critical: 20 });
    expect(loose(1)).toBeCloseTo(0.5, 5);
    expect(strict(1)).toBeGreaterThan(0.5);
  });
});

describe('heatBarStyle', () => {
  it('maps heat to a bar width and a colour on the dark heat ramp', () => {
    expect(heatBarStyle(0)).toEqual({ width: '0px', background: ramp(HEAT.dark, 0) });
    const mid = heatBarStyle(0.5);
    expect(parseInt(mid.width, 10)).toBeGreaterThan(0);
    expect(mid.background).toBe(ramp(HEAT.dark, 0.5));
    const hot = heatBarStyle(1);
    expect(hot.background).toBe(HEAT.dark.at(-1));
    expect(parseInt(hot.width, 10)).toBeGreaterThan(parseInt(mid.width, 10));
    expect(parseInt(hot.width, 10)).toBeLessThanOrEqual(24);
  });

  it('clamps out-of-range heat', () => {
    expect(heatBarStyle(-1)).toEqual(heatBarStyle(0));
    expect(heatBarStyle(7)).toEqual(heatBarStyle(1));
  });
});
