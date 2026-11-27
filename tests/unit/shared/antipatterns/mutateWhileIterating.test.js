// XLAP-014 (epic 41 §3.4): the collections/mutate-while-iterating rule.
//
// Fires only when the loop iterable and the mutation receiver are the same
// plain identifier and the call is a modelled collection mutator; silent when
// the loop iterates a copy. Fixtures in tests/fixtures/antipatterns/
// mutate-while-iterating/ cover the four §3.4 categories (positive, negative,
// ambiguous → no finding, regression) for the JS family, Python and Ruby;
// expected.json lists the 1-based lines of each finding per file.
//
// The rule compares a field of the enclosing Loop with a field of the Call
// itself, so the predicate language gains `otherIn: "inner"` (inside a
// `within`, `other` is read from the record the `within` was asked about).
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, AntipatternCatalogueError } from '../../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../../src/shared/antipatterns/engine.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/antipatterns/mutate-while-iterating');
const RULE_ID = 'collections/mutate-while-iterating';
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
  it('is in the collections catalogue as a correctness rule over Call, needing a name', () => {
    const r = catalogue.byId.get(RULE_ID);
    expect(r).toBeDefined();
    expect(r).toMatchObject({ theme: 'collections', category: 'correctness', concept: 'Call', needs: 'name' });
    expect(r.message).toMatch(/skip|exception|error/i);
  });

  it('each family models its collection mutators and copy idioms', () => {
    const models = Object.fromEntries(['js', 'python', 'ruby'].map((f) => [f, JSON.parse(fs.readFileSync(path.join(root, `src/shared/antipatterns/models/${f}.json`), 'utf8'))]));
    expect(models.js.collectionMutators).toEqual(expect.arrayContaining(['splice', 'push', 'pop']));
    expect(models.python.collectionMutators).toEqual(expect.arrayContaining(['remove', 'append', 'pop']));
    expect(models.ruby.collectionMutators).toEqual(expect.arrayContaining(['delete', 'push', 'pop']));
    expect(models.js.copyIdioms).toEqual(expect.arrayContaining(['[...*]', '*.slice()']));
    expect(models.python.copyIdioms).toEqual(expect.arrayContaining(['list(*)', '*[:]']));
    expect(models.ruby.copyIdioms).toEqual(expect.arrayContaining(['*.dup', '*.to_a']));
  });

  it('maturity stays audit for every language', () => {
    for (const l of catalogue.languages) expect(catalogue.maturityOf(RULE_ID, l)).toBe('audit');
  });
});

describe('AC1: fires only for the same plain identifier and a modelled mutator', () => {
  it.each([
    ['javascript', 'function f(xs) {\n  for (const x of xs) {\n    xs.splice(0, 1);\n  }\n}\n', [3]],
    ['javascript', 'function f(xs) {\n  xs.forEach((x) => {\n    xs.push(x);\n  });\n}\n', [3]],
    ['typescript', 'function f(xs: number[]) {\n  for (const x of xs) {\n    xs.pop();\n  }\n}\n', [3]],
    ['python', 'def f(xs):\n    for x in xs:\n        xs.remove(x)\n', [3]],
    ['python', 'def f(xs):\n    return [xs.pop() for x in xs]\n', [2]],
    ['ruby', 'def f(xs)\n  xs.each do |x|\n    xs.delete(x)\n  end\nend\n', [3]],
  ])('%s: mutating the iterated collection fires', (language, text, expected) => {
    expect(lines(language, text)).toEqual(expected);
  });

  it.each([
    ['javascript', 'another collection', 'function f(xs, ys) {\n  for (const x of xs) ys.push(x);\n}\n'],
    ['javascript', 'a member receiver', 'function f() {\n  for (const x of this.xs) this.xs.push(x);\n}\n'],
    ['javascript', 'a non-mutator', 'function f(xs) {\n  for (const x of xs) xs.includes(x);\n}\n'],
    ['javascript', 'the loop element', 'function f(rows) {\n  for (const row of rows) row.push(0);\n}\n'],
    ['javascript', 'a while loop', 'function f(q) {\n  while (q.length) q.shift();\n}\n'],
    ['python', 'another collection', 'def f(xs, ys):\n    for x in xs:\n        ys.append(x)\n'],
    ['python', 'a member receiver', 'def f(self):\n    for x in self.xs:\n        self.xs.remove(x)\n'],
    ['python', 'a non-mutator', 'def f(xs):\n    for x in xs:\n        xs.count(x)\n'],
    ['ruby', 'another collection', 'def f(xs, ys)\n  xs.each { |x| ys.push(x) }\nend\n'],
    ['ruby', 'an instance variable', 'def f\n  @xs.each { |x| @xs.delete(x) }\nend\n'],
    ['ruby', 'a non-mutator', 'def f(xs)\n  xs.each { |x| xs.include?(x) }\nend\n'],
  ])('%s: silent for %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });
});

describe('AC2: silent when iterating a copy', () => {
  it.each([
    ['javascript', '[...x]', 'function f(x) {\n  for (const a of [...x]) x.splice(0, 1);\n}\n'],
    ['javascript', 'x.slice()', 'function f(x) {\n  for (const a of x.slice()) x.splice(0, 1);\n}\n'],
    ['javascript', 'x.slice().forEach', 'function f(x) {\n  x.slice().forEach((a) => x.push(a));\n}\n'],
    ['python', 'list(x)', 'def f(x):\n    for a in list(x):\n        x.remove(a)\n'],
    ['python', 'x[:]', 'def f(x):\n    for a in x[:]:\n        x.remove(a)\n'],
    ['ruby', 'x.dup', 'def f(x)\n  x.dup.each { |a| x.delete(a) }\nend\n'],
    ['ruby', 'x.to_a', 'def f(x)\n  x.to_a.each { |a| x.delete(a) }\nend\n'],
  ])('%s: %s', (language, _idiom, text) => {
    expect(lines(language, text)).toEqual([]);
  });
});

describe('AC3: fixtures in all four categories for the JS family, Python and Ruby', () => {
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

  it.each(fs.readdirSync(FIXTURES).filter((f) => f !== 'expected.json').sort())('%s', (file) => {
    const language = LANGUAGE_OF[path.extname(file).slice(1)];
    const text = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
    expect(lines(language, text)).toEqual(expected[file]);
  });
});

describe('AC3: the labelling-harness run is recorded (ids and counts only)', () => {
  const RUN = path.join(root, 'scripts/antipatterns/labels/runs/collections-mutate-while-iterating.json');
  const run = () => JSON.parse(fs.readFileSync(RUN, 'utf8'));

  it('exists for this rule, made by the harness, and leaves maturity at audit', () => {
    expect(fs.existsSync(RUN)).toBe(true);
    const r = run();
    expect(r).toMatchObject({ kind: 'insight-antipattern-harness-run', version: 1, rule: RULE_ID, harness: 'scripts/antipatterns/label.mjs', maturity: 'audit' });
    expect(Number.isNaN(Date.parse(r.ranAt))).toBe(false);
    expect(r.perPair).toBe(60);
  });

  it('covers the corpus repos at a pinned HEAD, with per-language counts that add up to the sample', () => {
    const r = run();
    expect(r.repos.length).toBeGreaterThanOrEqual(3);
    expect(r.repos.map((x) => x.name)).toEqual(expect.arrayContaining(['ombuto-codebase-insight', 'librechat']));
    let total = 0;
    for (const repo of r.repos) {
      expect(repo.head).toMatch(/^[0-9a-f]{40}$/);
      for (const [language, n] of Object.entries(repo.findings)) {
        expect(Object.values(LANGUAGE_OF)).toContain(language);
        expect(Number.isInteger(n) && n >= 0).toBe(true);
        total += n;
      }
    }
    expect(r.totalFindings).toBe(total);
    expect(r.sampled.length).toBeLessThanOrEqual(total);
    for (const s of r.sampled) {
      expect(Object.keys(s).sort()).toEqual(['fingerprint', 'language', 'repo']);
      expect(s.fingerprint).toMatch(/^[0-9a-f]{32}$/);
      expect(r.repos.map((x) => x.name)).toContain(s.repo);
    }
  });

  it('holds no source text, paths or messages (NFR-076)', () => {
    const text = fs.readFileSync(RUN, 'utf8');
    for (const key of ['"context"', '"path"', '"message"', '"fix"', '"line"']) expect(text).not.toContain(key);
  });
});

describe('predicate language: otherIn "inner" compares with the record inside the within', () => {
  const tmpDirs = [];
  afterEach(() => {
    for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const emptyModel = (family, languages) => ({
    family, version: 1, languages, ormQueries: [], asyncApis: [], blockingCalls: [], collectionMutators: [], copyIdioms: [],
    intentSignals: { comments: [], intentNames: [], valueErrorTypes: [], cleanupCalls: [], noSideEffects: [], fireAndForget: [] },
  });

  const toyRule = (where) => ({
    id: 'collections/toy', theme: 'collections', category: 'correctness', severity: 'warning', concept: 'Call',
    where, unless: [], needs: 'name', message: 'A toy rule for the predicate tests.', fix: 'Nothing to fix here.',
    replacesSmells: [], source: 'original', licence: 'original',
  });

  function load(where) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap014-'));
    tmpDirs.push(tmp);
    fs.mkdirSync(path.join(tmp, 'rules'));
    fs.mkdirSync(path.join(tmp, 'models'));
    fs.writeFileSync(path.join(tmp, 'rules', 'collections.json'), JSON.stringify({ theme: 'collections', version: 1, rules: [toyRule(where)] }));
    fs.writeFileSync(path.join(tmp, 'models', 'js.json'), JSON.stringify(emptyModel('js', ['javascript'])));
    fs.writeFileSync(path.join(tmp, 'maturity.json'), JSON.stringify({ version: 1, entries: [] }));
    return loadAntipatternCatalogue({ rulesDir: path.join(tmp, 'rules'), modelsDir: path.join(tmp, 'models'), maturityPath: path.join(tmp, 'maturity.json') });
  }

  const call = (receiver) => ({ kind: 'Call', language: 'javascript', resolution: 'name', receiver, unresolved: [] });
  const loop = (iterable) => ({ kind: 'Loop', iterable, unresolved: [] });

  it('reads `other` from the inner record', () => {
    const r = load([{ within: 'Loop', where: [{ field: 'iterable', op: 'eqField', other: 'receiver.0', otherIn: 'inner' }] }]).byId.get('collections/toy');
    expect(r.matches(call(['xs']), { enclosing: () => [loop('xs')] })).toBe(true);
    expect(r.matches(call(['ys']), { enclosing: () => [loop('xs')] })).toBe(false);
    expect(r.matches(call([]), { enclosing: () => [loop('xs')] })).toBe(false); // unknown → silent
  });

  it('is only allowed inside a within, with eqField / neField, on a field of the inner concept', () => {
    expect(() => load([{ field: 'callee', op: 'eqField', other: 'callee', otherIn: 'inner' }])).toThrow(AntipatternCatalogueError);
    expect(() => load([{ within: 'Loop', where: [{ field: 'iterable', op: 'eq', value: 'x', otherIn: 'inner' }] }])).toThrow(/otherIn/);
    expect(() => load([{ within: 'Loop', where: [{ field: 'iterable', op: 'eqField', other: 'loopKind', otherIn: 'inner' }] }])).toThrow(/not a field of Call/);
  });
});
