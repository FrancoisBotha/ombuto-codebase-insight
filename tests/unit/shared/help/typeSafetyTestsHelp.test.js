// Type Safety and Tests help (TSAFE-006, epic 40 §4.6): quality.md and the
// metrics.json glossary describe the same rules the screen and the screen
// context state: smell rules skip test files and Rust #[cfg(test)] modules,
// each rule counts once per file toward the score, and a Rust file with an
// inline test module counts as tested.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SMELL_TEST_CODE_RULE, INLINE_TESTS_RULE, INLINE_TESTS_TAG } from '../../../../src/shared/help/qualityRules.js';
import { SMELL_COUNTING_RULE } from '../../../../src/shared/report/healthScore.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const metric = (id) => JSON.parse(read('src/shared/help/metrics.json')).find((m) => m.id === id);

describe('Type Safety and Tests help (TSAFE-006)', () => {
  it('states the rules once in a shared module', () => {
    expect(SMELL_TEST_CODE_RULE).toMatch(/Test files and Rust #\[cfg\(test\)\] modules are not checked/);
    expect(SMELL_COUNTING_RULE).toMatch(/once per file/);
    expect(INLINE_TESTS_TAG).toBe('inline tests');
    expect(INLINE_TESTS_RULE).toMatch(/#\[cfg\(test\)\]/);
  });

  it('quality.md describes test-code exclusion, per-file-rule scoring and inline tests', () => {
    const md = read('src/shared/help/screens/quality.md');
    expect(md).toContain('#[cfg(test)]');
    expect(md).toMatch(/not checked/);
    expect(md).toMatch(/once per file/);
    expect(md).toMatch(/inline tests/);
  });

  it('metrics.json describes the same rules', () => {
    const smells = metric('smells');
    expect(smells.long).toContain('#[cfg(test)]');
    expect(smells.long).toMatch(/not checked/);
    expect(smells.long).toMatch(/once per file/);
    expect(metric('untested_files').long).toMatch(/#\[cfg\(test\)\]/);
    expect(metric('test_to_source_ratio').long).toMatch(/inline tests/);
  });
});
