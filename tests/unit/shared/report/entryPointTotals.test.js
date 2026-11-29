// QFP-009 (epic 51 FR-256): a total of entry points always gives production
// and test entries separately, "153 entry points, 228 test entries".
import { describe, it, expect } from 'vitest';
import { entryPointTotals, entryPointTotalsText } from '../../../../src/shared/report/entryPointTotals.js';

describe('entryPointTotalsText', () => {
  it('states production and test entries separately for a repository with both kinds', () => {
    expect(entryPointTotalsText(153, 228)).toBe('153 entry points, 228 test entries');
    expect(entryPointTotalsText(1, 1)).toBe('1 entry point, 1 test entry');
    expect(entryPointTotalsText(1530, 2280)).toBe('1,530 entry points, 2,280 test entries');
  });

  it('says 0 entry points for a repository with tests only', () => {
    expect(entryPointTotalsText(0, 228)).toBe('0 entry points, 228 test entries');
  });

  it('still names the test count when there are no tests, and reads bad input as 0', () => {
    expect(entryPointTotalsText(5, 0)).toBe('5 entry points, 0 test entries');
    expect(entryPointTotalsText(undefined, null)).toBe('0 entry points, 0 test entries');
  });
});

describe('entryPointTotals', () => {
  it('gives the counts and the text', () => {
    expect(entryPointTotals(153, 228)).toEqual({ prod: 153, test: 228, text: '153 entry points, 228 test entries' });
    expect(entryPointTotals(0, 7)).toEqual({ prod: 0, test: 7, text: '0 entry points, 7 test entries' });
  });
});
