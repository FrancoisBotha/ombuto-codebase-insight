// XLAP-015 (epic 41 §3.4): the logic/duplicate-condition rule.
//
// Fires when two conditions in one if / else-if / elif / elsif chain
// normalise to the same text and the chain calls nothing (a call, await,
// assignment or update anywhere in the chain may change the answer, so the
// rule is silent). Fixtures in tests/fixtures/antipatterns/duplicate-condition/
// cover the four §3.4 categories (positive, negative, ambiguous → no finding,
// regression) for the JS family, Python and Ruby; expected.json lists the
// 1-based line of each finding (the `if` that starts the chain) per file.
//
// The rule asks whether a list field holds two equal items, so the predicate
// language gains `hasDuplicate` (with an optional `key`).
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, AntipatternCatalogueError } from '../../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../../src/shared/antipatterns/engine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/antipatterns/duplicate-condition');
const RULE_ID = 'logic/duplicate-condition';
const CATEGORIES = ['positive', 'negative', 'ambiguous', 'regression'];
const FAMILY_EXT = { js: ['js', 'ts'], python: ['py'], ruby: ['rb'] };
const LANGUAGE_OF = { js: 'javascript', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby' };

let grammars;
let catalogue;
const trees = [];

beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  catalogue = loadAntipatternCatalogue();
});

afterAll(() => {
  for (const t of trees.splice(0)) t.delete();
});

function findings(language, text) {
  const tree = grammars.parse(language, text);
  trees.push(tree);
  return matchBlob({ tree, language, path: `src/sample.${language}`, text }).filter((r) => r.rule_id === RULE_ID);
}

const lines = (language, text) => findings(language, text).map((r) => r.start_line);

describe('the shipped rule', () => {
  it('is in the logic catalogue as a correctness rule over Branch', () => {
    const r = catalogue.byId.get(RULE_ID);
    expect(r).toBeDefined();
    expect(r).toMatchObject({ theme: 'logic', category: 'correctness', concept: 'Branch', needs: 'name' });
    expect(r.message).toMatch(/never run/i);
    expect(r.fix.length).toBeGreaterThan(10);
  });

  it('maturity stays audit for every language', () => {
    for (const l of catalogue.languages) expect(catalogue.maturityOf(RULE_ID, l)).toBe('audit');
  });

  it('stores no source text in its rows', () => {
    const rows = findings('javascript', 'function f(x) {\n  if (x === "SECRET_LITERAL") return 1;\n  else if (x === "SECRET_LITERAL") return 2;\n}\n');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('SECRET_LITERAL');
  });
});

describe('AC1: fires when two conditions in one chain normalise to the same text and call nothing', () => {
  it.each([
    ['javascript', 'if / else if', 'function f(a, b) {\n  if (a) return 1;\n  else if (b) return 2;\n  else if (a) return 3;\n}\n', [2]],
    ['typescript', 'if / else if', 'function f(x: number) {\n  if (x > 1) return 1;\n  else if (x > 1) return 2;\n  return 0;\n}\n', [2]],
    ['tsx', 'if / else if', 'export function f(x: number) {\n  if (x > 1) return <a />;\n  else if (x > 1) return <b />;\n  return null;\n}\n', [2]],
    ['javascript', 'whitespace, comments and parentheses', 'function f(a, b) {\n  if (a && b) return 1;\n  else if (( a  && /* x */ b )) return 2;\n}\n', [2]],
    ['python', 'if / elif', 'def f(a, b):\n    if a:\n        return 1\n    elif b:\n        return 2\n    elif a:\n        return 3\n', [2]],
    ['ruby', 'if / elsif', 'def f(a, b)\n  if a\n    1\n  elsif b\n    2\n  elsif a\n    3\n  end\nend\n', [2]],
  ])('%s: %s', (language, _what, text, expected) => {
    expect(lines(language, text)).toEqual(expected);
  });

  it.each([
    ['javascript', 'distinct conditions', 'function f(a, b) {\n  if (a) return 1;\n  else if (b) return 2;\n}\n'],
    ['javascript', 'a call in the repeated condition', 'function f(q) {\n  if (q.isEmpty()) return 1;\n  else if (q.isEmpty()) return 2;\n}\n'],
    ['javascript', 'a call elsewhere in the chain', 'function f(s, g) {\n  if (s.ok) return 1;\n  else if (g(s)) return 2;\n  else if (s.ok) return 3;\n}\n'],
    ['javascript', 'an update in the condition', 'function f(i) {\n  if (i++ > 3) return 1;\n  else if (i++ > 3) return 2;\n}\n'],
    ['javascript', 'separate if statements', 'function f(a) {\n  if (a) g();\n  if (a) h();\n}\n'],
    ['javascript', 'duplicate switch cases', 'function f(x) {\n  switch (x) {\n    case 1: return 1;\n    case 1: return 2;\n  }\n}\n'],
    ['python', 'a call in the repeated condition', 'def f(q):\n    if q.empty():\n        return 1\n    elif q.empty():\n        return 2\n'],
    ['python', 'a walrus in the condition', 'def f(it):\n    if (n := it.step):\n        return 1\n    elif (n := it.step):\n        return 2\n'],
    ['ruby', 'a method call in the repeated condition', 'def f(q)\n  if q.pop\n    1\n  elsif q.pop\n    2\n  end\nend\n'],
    ['ruby', 'a bare method name', 'def f\n  if ready\n    1\n  elsif ready\n    2\n  end\nend\n'],
    ['ruby', 'duplicate when clauses', 'def f(x)\n  case x\n  when 1 then 1\n  when 1 then 2\n  end\nend\n'],
  ])('%s: silent for %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });
});

describe('AC2: fixtures in all four categories for the JS family, Python and Ruby', () => {
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected.json'), 'utf8'));
  const files = fs.readdirSync(FIXTURES).filter((f) => f !== 'expected.json').sort();

  it.each(Object.entries(FAMILY_EXT))('%s has a fixture in every category', (_family, exts) => {
    for (const c of CATEGORIES) expect(files.some((f) => exts.some((e) => f === `${c}.${e}`))).toBe(true);
  });

  it('every fixture file has an expected entry, and ambiguous / negative / regression files expect none', () => {
    expect(Object.keys(expected).sort()).toEqual(files);
    for (const [file, want] of Object.entries(expected)) {
      if (!file.startsWith('positive.')) expect(want).toEqual([]);
      else expect(want.length).toBeGreaterThan(0);
    }
  });

  it.each(files)('%s', (file) => {
    const language = LANGUAGE_OF[path.extname(file).slice(1)];
    const text = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
    expect(lines(language, text)).toEqual(expected[file]);
  });
});

describe('predicate language: hasDuplicate', () => {
  const tmpDirs = [];
  afterEach(() => {
    for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const emptyModel = (family, languages) => ({
    family, version: 1, languages, ormQueries: [], asyncApis: [], blockingCalls: [], collectionMutators: [], copyIdioms: [],
    intentSignals: { comments: [], intentNames: [], valueErrorTypes: [], cleanupCalls: [], noSideEffects: [], fireAndForget: [] },
  });

  const toyRule = (where) => ({
    id: 'logic/toy', theme: 'logic', category: 'correctness', severity: 'warning', concept: 'Branch',
    where, unless: [], needs: 'name', message: 'A toy rule for the predicate tests.', fix: 'Nothing to fix here.',
    replacesSmells: [], source: 'original', licence: 'original',
  });

  function load(where) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap015-'));
    tmpDirs.push(tmp);
    fs.mkdirSync(path.join(tmp, 'rules'));
    fs.mkdirSync(path.join(tmp, 'models'));
    fs.writeFileSync(path.join(tmp, 'rules', 'logic.json'), JSON.stringify({ theme: 'logic', version: 1, rules: [toyRule(where)] }));
    fs.writeFileSync(path.join(tmp, 'models', 'js.json'), JSON.stringify(emptyModel('js', ['javascript'])));
    fs.writeFileSync(path.join(tmp, 'maturity.json'), JSON.stringify({ version: 1, entries: [] }));
    return loadAntipatternCatalogue({ rulesDir: path.join(tmp, 'rules'), modelsDir: path.join(tmp, 'models'), maturityPath: path.join(tmp, 'maturity.json') });
  }

  const branch = (chain, unresolved = []) => ({ kind: 'Branch', language: 'javascript', chain, unresolved });
  const entry = (condition) => ({ condition, pure: true });

  it('with a key: true when two items share the key value, false when all differ', () => {
    const r = load([{ field: 'chain', op: 'hasDuplicate', key: 'condition' }]).byId.get('logic/toy');
    expect(r.matches(branch([entry('a'), entry('b'), entry('a')]))).toBe(true);
    expect(r.matches(branch([entry('a'), entry('b')]))).toBe(false);
    expect(r.matches(branch([]))).toBe(false);
  });

  it('is unknown (silent) when the field is unresolved, not a list, or a key is missing without a duplicate', () => {
    const r = load([{ not: { field: 'chain', op: 'hasDuplicate', key: 'condition' } }]).byId.get('logic/toy');
    // `not` of unknown is unknown, so only a definite "no duplicate" matches.
    expect(r.matches(branch([entry('a'), entry('b')]))).toBe(true);
    expect(r.matches(branch([entry('a'), entry('b')], ['chain']))).toBe(false);
    expect(r.matches(branch('a'))).toBe(false);
    expect(r.matches(branch([entry('a'), entry(null)]))).toBe(false);
  });

  it('without a key compares whole items', () => {
    const r = load([{ field: 'chain', op: 'hasDuplicate' }]).byId.get('logic/toy');
    expect(r.matches(branch(['x', 'y', 'x']))).toBe(true);
    expect(r.matches(branch([{ c: 1 }, { c: 1 }]))).toBe(true);
    expect(r.matches(branch(['x', 'y']))).toBe(false);
  });

  it('key is only for hasDuplicate', () => {
    expect(() => load([{ field: 'chain', op: 'exists', key: 'condition' }])).toThrow(AntipatternCatalogueError);
    expect(() => load([{ field: 'chain', op: 'exists', key: 'condition' }])).toThrow(/key/);
  });
});
