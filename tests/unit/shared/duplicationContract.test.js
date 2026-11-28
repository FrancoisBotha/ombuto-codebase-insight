import { describe, it, expect } from 'vitest';
import { classifyTokens, eligibleFile, compatibleLanguages, queryEnvelope, MIN_MATCHED_TOKENS, DUPLICATION_VERSION } from '../../../src/shared/duplication/contract.js';

const id = (text) => ({ kind: 'identifier', text });
const lit = (text) => ({ kind: 'literal', text });
describe('duplication evidence contract v1', () => {
  it('preserves ordered identifiers, operators and literal values', () => {
    expect(classifyTokens([id('a'), lit('"allow"')], [id('a'), lit('"allow"')])).toBe('exact');
    expect(classifyTokens([id('a'), lit('"allow"')], [id('a'), lit('"deny"')])).toBe('changed_literal');
    expect(classifyTokens([id('a'), { kind: 'syntax', text: '+' }], [{ kind: 'syntax', text: '+' }, id('a')])).toBe('different');
  });
  it('requires a bijective identifier map and treats missing evidence as unavailable', () => {
    expect(classifyTokens([id('a'), id('a')], [id('b'), id('b')])).toBe('structural');
    expect(classifyTokens([id('a'), id('a')], [id('b'), id('c')])).toBe('different');
    expect(classifyTokens([id('a'), id('b')], [id('c'), id('c')])).toBe('different');
    expect(classifyTokens([], [])).toBe('unavailable');
    expect(classifyTokens(null, [id('a')])).toBe('unavailable');
  });
  it('shares scope, includes tests, and uses token size and grammar compatibility', () => {
    expect(MIN_MATCHED_TOKENS).toBe(50);
    expect(eligibleFile({ path: 'tests/a.js', language: 'javascript', parseStatus: 'parsed' })).toBe(true);
    expect(eligibleFile({ path: 'node_modules/a.js', language: 'javascript', parseStatus: 'parsed' })).toBe(false);
    expect(compatibleLanguages('javascript', 'typescript')).toBe(false);
    expect(compatibleLanguages('javascript', 'javascript')).toBe(true);
  });
  it('keeps query caps independent of incomplete analysis and rejects legacy versions', () => {
    expect(queryEnvelope({ algorithm_version: DUPLICATION_VERSION, status: 'complete', candidate_count: 10, verified_count: 5, skipped_count: 0 }, 5, [1])).toMatchObject({ capped: true, incomplete: false, returned: 1 });
    expect(queryEnvelope(null, 0, [])).toMatchObject({ available: false, incomplete: true, reason: 'reanalysis_required' });
    // DUPHL-001: results stored by duplication-v1 need a re-analysis.
    expect(queryEnvelope({ algorithm_version: 'duplication-v1', status: 'complete', candidate_count: 10, verified_count: 5, skipped_count: 0 }, 5, [1]))
      .toMatchObject({ available: false, reason: 'reanalysis_required' });
  });
  it('does not classify unsupported or malformed tokens as verified evidence', () => {
    for (const tokens of [[{}], [null], [{ kind: 'comment', text: '// a' }], [{ kind: 'syntax', text: '' }]]) {
      expect(classifyTokens(tokens, tokens)).toBe('unavailable');
    }
  });
  it('exposes the persisted reason for incomplete discovery independently of the cap', () => {
    expect(queryEnvelope({ algorithm_version: DUPLICATION_VERSION, status: 'incomplete',
      candidate_count: 100, verified_count: 4, skipped_count: 96, reason: 'candidate_budget' }, 2, [1, 2]))
      .toMatchObject({ available: true, incomplete: true, capped: false, reason: 'candidate_budget', skipped: 96 });
  });
});
