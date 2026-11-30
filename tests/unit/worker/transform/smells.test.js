// Language smell rules (CQUAL-004, FR-045; Ruby: RUBY-006, FR-182; C and C++: CCPP-007, FR-261). Each rule runs against a positive
// and a negative fixture in tests/fixtures/smells/: the positive fixture must
// produce the rule at the listed lines, the negative one (near misses in
// comments, strings and look-alike code) must not produce it at all.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { SMELL_RULES, detectSmells } from '../../../../src/worker/transform/smells.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/smells');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

/** rule id → fixture base name, language and the lines the positive fixture flags. */
const CASES = [
  { ruleId: 'ts/any', base: 'ts-any', ext: 'ts', language: 'typescript', lines: [2, 5, 6, 7] },
  { ruleId: 'ts/ts-ignore', base: 'ts-ignore', ext: 'ts', language: 'typescript', lines: [2] },
  { ruleId: 'ts/ts-expect-error', base: 'ts-expect-error', ext: 'ts', language: 'typescript', lines: [2] },
  { ruleId: 'js/eslint-disable', base: 'eslint-disable', ext: 'js', language: 'javascript', lines: [1, 3] },
  { ruleId: 'ts/non-null-assertion', base: 'non-null', ext: 'ts', language: 'typescript', lines: [2, 3] },
  { ruleId: 'py/bare-except', base: 'bare-except', ext: 'py', language: 'python', lines: [4] },
  { ruleId: 'py/mutable-default', base: 'mutable-default', ext: 'py', language: 'python', lines: [1, 7] },
  { ruleId: 'rust/unwrap', base: 'unwrap', ext: 'rs', language: 'rust', lines: [2] },
  { ruleId: 'rust/unsafe', base: 'unsafe', ext: 'rs', language: 'rust', lines: [2] },
  { ruleId: 'go/ignored-error', base: 'ignored-error', ext: 'go', language: 'go', lines: [9, 10, 11] },
  { ruleId: 'java/generic-catch', base: 'generic-catch', ext: 'java', language: 'java', lines: [5, 10] },
  { ruleId: 'java/empty-catch', base: 'empty-catch', ext: 'java', language: 'java', lines: [5] },
  { ruleId: 'csharp/generic-catch', base: 'generic-catch', ext: 'cs', language: 'c_sharp', lines: [4, 6] },
  { ruleId: 'csharp/empty-catch', base: 'empty-catch', ext: 'cs', language: 'c_sharp', lines: [4] },
  { ruleId: 'ruby/rescue-exception', base: 'rescue-exception', ext: 'rb', language: 'ruby', lines: [3, 10] },
  { ruleId: 'ruby/swallowed-rescue', base: 'swallowed-rescue', ext: 'rb', language: 'ruby', lines: [3, 8, 13, 16] },
  { ruleId: 'ruby/string-eval', base: 'string-eval', ext: 'rb', language: 'ruby', lines: [1, 2, 3, 4, 8, 9, 10, 11] },
  { ruleId: 'ruby/global-variable', base: 'global-variable', ext: 'rb', language: 'ruby', lines: [1, 3, 5] },
  { ruleId: 'ruby/method-missing', base: 'method-missing', ext: 'rb', language: 'ruby', lines: [2] },
  { ruleId: 'ruby/rubocop-disable', base: 'rubocop-disable', ext: 'rb', language: 'ruby', lines: [1, 3] },
  // C and C++ (CCPP-007, FR-261).
  { ruleId: 'c/goto', base: 'goto', ext: 'c', language: 'c', lines: [2] },
  { ruleId: 'c/unbounded-string-function', base: 'unbounded-string-function', ext: 'cpp', language: 'cpp', lines: [3, 4, 5, 6, 7] },
  { ruleId: 'cpp/c-style-cast', base: 'c-style-cast', ext: 'cpp', language: 'cpp', lines: [2, 3, 5] },
  { ruleId: 'cpp/using-namespace-in-header', base: 'using-namespace-in-header', ext: 'hpp', language: 'cpp', lines: [2, 4] },
  { ruleId: 'cpp/swallowed-catch-all', base: 'swallowed-catch-all', ext: 'cpp', language: 'cpp', lines: [2, 5] },
  { ruleId: 'c/nolint', base: 'nolint', ext: 'c', language: 'c', lines: [1, 2, 4] },
  { ruleId: 'c/pragma-warning-disable', base: 'pragma-warning-disable', ext: 'c', language: 'c', lines: [2, 3, 4] },
  { ruleId: 'c/pragma-diagnostic-ignored', base: 'pragma-diagnostic-ignored', ext: 'c', language: 'c', lines: [2, 3] },
];

const run = (c, kind) => {
  const file = `${c.base}.${kind}.${c.ext}`;
  return detectSmells({ path: `src/${file}`, language: c.language, content: read(file) });
};

describe('smell rule registry', () => {
  it('has one rule per smell, each with rule_id, languages, severity and message', () => {
    expect(SMELL_RULES.map((r) => r.id).sort()).toEqual(CASES.map((c) => c.ruleId).sort());
    for (const r of SMELL_RULES) {
      expect(r.id).toMatch(/^[a-z]+\/[a-z-]+$/);
      expect(['info', 'warning', 'error']).toContain(r.severity);
      expect(typeof r.message).toBe('string');
      expect(r.message.length).toBeGreaterThan(0);
      expect(Array.isArray(r.languages)).toBe(true);
      expect(r.languages.length).toBeGreaterThan(0);
    }
  });

  it('covers TS/JS, Python, Rust, Go, Java, C#, Ruby, C and C++', () => {
    const langs = new Set(SMELL_RULES.flatMap((r) => r.languages));
    for (const l of ['javascript', 'typescript', 'tsx', 'python', 'rust', 'go', 'java', 'c_sharp', 'ruby', 'c', 'cpp']) expect(langs.has(l), l).toBe(true);
  });

  it('counts # rubocop:disable like the @ts-ignore suppression (a warning per directive)', () => {
    const ts = SMELL_RULES.find((r) => r.id === 'ts/ts-ignore');
    const rb = SMELL_RULES.find((r) => r.id === 'ruby/rubocop-disable');
    expect(rb.severity).toBe(ts.severity);
  });
});

describe.each(CASES)('$ruleId', (c) => {
  it('flags the positive fixture at the expected lines', () => {
    const found = run(c, 'positive').filter((s) => s.ruleId === c.ruleId);
    expect(found.map((s) => s.line)).toEqual(c.lines);
    const rule = SMELL_RULES.find((r) => r.id === c.ruleId);
    for (const s of found) {
      expect(s).toEqual({ line: s.line, language: c.language, ruleId: c.ruleId, severity: rule.severity, message: rule.message });
    }
  });

  it('does not flag the negative fixture', () => {
    expect(run(c, 'negative').filter((s) => s.ruleId === c.ruleId)).toEqual([]);
  });
});

describe('detectSmells', () => {
  it('applies the TS/JS rules to tsx files and the comment rules to plain JavaScript', () => {
    const tsx = detectSmells({ path: 'a.tsx', language: 'tsx', content: 'const x: any = el!.value; // @ts-ignore\n' });
    expect(tsx.map((s) => s.ruleId).sort()).toEqual(['ts/any', 'ts/non-null-assertion', 'ts/ts-ignore']);
    const js = detectSmells({ path: 'a.js', language: 'javascript', content: '// @ts-ignore\nconst x = y;\n' });
    expect(js.map((s) => s.ruleId)).toEqual(['ts/ts-ignore']);
  });

  it('returns nothing for languages without rules, empty content and generated or vendored paths', () => {
    expect(detectSmells({ path: 'a.sql', language: 'sql', content: 'SELECT 1;' })).toEqual([]);
    expect(detectSmells({ path: 'a.ts', language: 'typescript', content: '' })).toEqual([]);
    expect(detectSmells({ path: 'a.ts', language: 'typescript', content: null })).toEqual([]);
    const smelly = read('ts-any.positive.ts');
    expect(detectSmells({ path: 'node_modules/pkg/index.ts', language: 'typescript', content: smelly })).toEqual([]);
    expect(detectSmells({ path: 'vendor/lib/a.ts', language: 'typescript', content: smelly })).toEqual([]);
    expect(detectSmells({ path: 'src/api.generated.ts', language: 'typescript', content: smelly })).toEqual([]);
    expect(detectSmells({ path: 'src/api.ts', language: 'typescript', content: `// @generated by protoc\n${smelly}` })).toEqual([]);
    const goGen = `// Code generated by stringer. DO NOT EDIT.\npackage x\nfunc f() {\n\tos.Remove("a")\n}\n`;
    expect(detectSmells({ path: 'x/kind_string.go', language: 'go', content: goGen })).toEqual([]);
    expect(detectSmells({ path: 'src/api.ts', language: 'typescript', content: smelly }).length).toBeGreaterThan(0);
  });

  it('returns findings sorted by line', () => {
    const out = detectSmells({ path: 'a.ts', language: 'typescript', content: '// eslint-disable\nlet a: any;\nlet b = c!;\n' });
    expect(out.map((s) => s.line)).toEqual([1, 2, 3]);
  });
});
