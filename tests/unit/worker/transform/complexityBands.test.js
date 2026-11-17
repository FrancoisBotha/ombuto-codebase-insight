// Pure complexity transforms (FNCPX-003, FR-012): cyclomatic from decision
// points and the band cut-offs documented in src/worker/transform/complexityBands.js.
import { describe, it, expect } from 'vitest';
import { BAND_CUTOFFS, bandOf, cyclomaticOf } from '../../../../src/worker/transform/complexityBands.js';

describe('cyclomaticOf', () => {
  it('is decision points + 1', () => {
    expect(cyclomaticOf(0)).toBe(1);
    expect(cyclomaticOf(1)).toBe(2);
    expect(cyclomaticOf(19)).toBe(20);
  });

  it('rejects non-integer or negative decision points', () => {
    expect(() => cyclomaticOf(-1)).toThrow(TypeError);
    expect(() => cyclomaticOf(1.5)).toThrow(TypeError);
    expect(() => cyclomaticOf('3')).toThrow(TypeError);
    expect(() => cyclomaticOf(null)).toThrow(TypeError);
  });
});

describe('bandOf', () => {
  it('documents the cut-offs: low <= 5, moderate 6..10, high 11..20, very_high > 20', () => {
    expect(BAND_CUTOFFS).toEqual({ low: 5, moderate: 10, high: 20 });
  });

  it('maps cyclomatic complexity to the band at and around each cut-off', () => {
    expect(bandOf(1)).toBe('low');
    expect(bandOf(5)).toBe('low');
    expect(bandOf(6)).toBe('moderate');
    expect(bandOf(10)).toBe('moderate');
    expect(bandOf(11)).toBe('high');
    expect(bandOf(20)).toBe('high');
    expect(bandOf(21)).toBe('very_high');
    expect(bandOf(500)).toBe('very_high');
  });

  it('rejects a cyclomatic value below 1', () => {
    expect(() => bandOf(0)).toThrow(TypeError);
    expect(() => bandOf(undefined)).toThrow(TypeError);
  });
});
