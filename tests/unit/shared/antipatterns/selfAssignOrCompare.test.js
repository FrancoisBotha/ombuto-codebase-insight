// XLAP-016 (epic 41 §3.4): the logic/self-assign-or-compare rule.
//
// Fires when both sides of a plain assignment or a comparison normalise to
// the same expression; silent for the NaN idiom (`x !== x` / `x != x`) and
// for property setters (JS `set`, Python `@property`, Ruby `attr_writer` /
// `def x=`), and whenever the adapter can't rule a setter out. Fixtures in
// tests/fixtures/antipatterns/self-assign-or-compare/ cover the four §3.4
// categories (positive, negative, ambiguous → no finding, regression) for the
// JS family, Python and Ruby; expected.json lists the 1-based lines of each
// finding per file.
//
// One rule covers two concepts (Assign and Compare), so a rule may name
// further concept kinds in `alsoConcepts`.
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, AntipatternCatalogueError, CONCEPT_FIELDS } from '../../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../../src/shared/antipatterns/engine.js';
import { concepts } from '../../../../src/shared/antipatterns/concepts/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/antipatterns/self-assign-or-compare');
const RULE_ID = 'logic/self-assign-or-compare';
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

function parse(language, text) {
  const tree = grammars.parse(language, text);
  trees.push(tree);
  return tree;
}

function findings(language, text) {
  return matchBlob({ tree: parse(language, text), language, path: `src/sample.${language}`, text }).filter((r) => r.rule_id === RULE_ID);
}

const lines = (language, text) => findings(language, text).map((r) => r.start_line);

describe('the shipped rule', () => {
  it('is in the logic catalogue as a correctness rule over Assign and Compare, needing a name', () => {
    const r = catalogue.byId.get(RULE_ID);
    expect(r).toBeDefined();
    expect(r).toMatchObject({ theme: 'logic', category: 'correctness', concept: 'Assign', alsoConcepts: ['Compare'], needs: 'name' });
    expect(r.message).toMatch(/nothing|always|same/i);
    expect(catalogue.rulesFor('Assign')).toContain(r);
    expect(catalogue.rulesFor('Compare')).toContain(r);
  });

  it('maturity stays audit for every language', () => {
    for (const l of catalogue.languages) expect(catalogue.maturityOf(RULE_ID, l)).toBe('audit');
  });

  it('Assign records carry propertySetter and inClassBody', () => {
    expect(CONCEPT_FIELDS.Assign).toEqual(expect.arrayContaining(['propertySetter', 'inClassBody']));
  });
});

describe('AC1: fires when both sides normalise to the same expression', () => {
  it.each([
    ['javascript', 'function f(a) {\n  a = a;\n}\n', [2]],
    ['javascript', 'function f(a) {\n  return a.b  ===  (a.b);\n}\n', [2]],
    ['javascript', 'class P {\n  constructor(x) {\n    this.x = this.x;\n  }\n}\n', [3]],
    ['typescript', 'function f(a: number) {\n  return a <= a;\n}\n', [2]],
    ['tsx', 'function f(a) {\n  a = a;\n  return <div />;\n}\n', [2]],
    ['python', 'def f(a):\n    a = a\n', [2]],
    ['python', 'class P:\n    def __init__(self, x):\n        self.x = self.x\n', [3]],
    ['python', 'def f(a):\n    return a.b == a.b\n', [2]],
    ['ruby', 'def f(a)\n  a = a\nend\n', [2]],
    ['ruby', 'def f\n  @a = @a\nend\n', [2]],
    ['ruby', 'def f(a)\n  a == a\nend\n', [2]],
  ])('%s: same sides fire', (language, text, expected) => {
    expect(lines(language, text)).toEqual(expected);
  });

  it.each([
    ['javascript', 'different sides', 'function f(a, b) {\n  a = b;\n  return a === b;\n}\n'],
    ['javascript', 'a compound assignment', 'function f(a) {\n  a += a;\n  a *= a;\n}\n'],
    ['javascript', 'sides that call something', 'function f(next) {\n  return next() === next();\n}\n'],
    ['python', 'different sides', 'def f(a, b):\n    a = b\n    return a == b\n'],
    ['python', 'a compound assignment', 'def f(a):\n    a += a\n'],
    ['python', 'sides that call something', 'def f(nxt):\n    return nxt() == nxt()\n'],
    ['ruby', 'different sides', 'def f(a, b)\n  a = b\n  a == b\nend\n'],
    ['ruby', 'an operator assignment', 'def f(a)\n  a += a\nend\n'],
    ['ruby', 'method calls', 'def f\n  fetch == fetch\nend\n'],
  ])('%s: silent for %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });

  it('the finding carries the operator as evidence and no source text', () => {
    const [row] = findings('javascript', 'function f(secretName) {\n  secretName = secretName;\n}\n');
    expect(row.evidence).toEqual([{ kind: 'Assign', operator: '=' }]);
    expect(JSON.stringify(row)).not.toContain('secretName = secretName');
  });
});

describe('AC2: silent for the NaN idiom and property setters', () => {
  it.each([
    ['javascript', 'x !== x', 'function f(x) {\n  return x !== x;\n}\n'],
    ['javascript', 'x != x', 'function f(x) {\n  return x != x;\n}\n'],
    ['typescript', 'x !== x', 'function f(x: number) {\n  return x !== x;\n}\n'],
    ['python', 'x != x', 'def f(x):\n    return x != x\n'],
    ['ruby', 'x != x', 'def f(x)\n  x != x\nend\n'],
  ])('%s: the NaN idiom %s', (language, _idiom, text) => {
    expect(lines(language, text)).toEqual([]);
  });

  it.each([
    ['javascript', 'inside a JS set accessor', 'class B {\n  set v(x) {\n    this._v = this._v;\n  }\n}\n'],
    ['javascript', 'a property with a JS set accessor', 'class B {\n  set v(x) {}\n  touch() {\n    this.v = this.v;\n  }\n}\n'],
    ['javascript', 'a private property with a set accessor', 'class B {\n  set #v(x) {}\n  touch() {\n    this.#v = this.#v;\n  }\n}\n'],
    ['python', 'inside a @x.setter', 'class B:\n    @property\n    def v(self):\n        return 1\n\n    @v.setter\n    def v(self, x):\n        self._v = self._v\n'],
    ['python', 'a @property attribute', 'class B:\n    @property\n    def v(self):\n        return 1\n\n    def touch(self):\n        self.v = self.v\n'],
    ['ruby', 'inside def x=', 'class B\n  def v=(x)\n    @v = @v\n  end\nend\n'],
    ['ruby', 'an attr_writer attribute', 'class B\n  attr_writer :v\n  def touch\n    self.v = self.v\n  end\nend\n'],
    ['ruby', 'an attr_accessor attribute', 'class B\n  attr_accessor :v\n  def touch\n    self.v = self.v\n  end\nend\n'],
  ])('%s: %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });

  it.each([
    ['javascript', 'an unknown receiver', 'function f(el) {\n  el.scrollTop = el.scrollTop;\n}\n'],
    ['javascript', 'a subclass (the setter may be inherited)', 'class C extends B {\n  m() {\n    this.v = this.v;\n  }\n}\n'],
    ['javascript', 'this outside a class', 'function F() {\n  this.v = this.v;\n}\n'],
    ['python', 'an unknown receiver', 'def f(o):\n    o.v = o.v\n'],
    ['python', 'a subclass (the property may be inherited)', 'class C(B):\n    def m(self):\n        self.v = self.v\n'],
    ['python', 'a class with __setattr__', 'class C:\n    def __setattr__(self, k, v):\n        pass\n\n    def m(self):\n        self.v = self.v\n'],
    ['ruby', 'a writer call on another object', 'def f(o)\n  o.v = o.v\nend\n'],
  ])('%s: silent when a setter cannot be ruled out: %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });

  it('the adapters mark the assigned property as a setter, not one, or unresolved', () => {
    const assign = (language, text, left) => concepts(parse(language, text), language, 'Assign').find((r) => r.left === left);
    expect(assign('javascript', 'class B {\n  set v(x) {}\n  m() { this.v = 1; this.w = 1; }\n}\n', 'this.v')).toMatchObject({ propertySetter: true });
    expect(assign('javascript', 'class B {\n  set v(x) {}\n  m() { this.v = 1; this.w = 1; }\n}\n', 'this.w')).toMatchObject({ propertySetter: false, unresolved: [] });
    expect(assign('javascript', 'function f(a) { a = 1; }\n', 'a')).toMatchObject({ propertySetter: false });
    expect(assign('javascript', 'function f(o) { o.v = 1; }\n', 'o.v').unresolved).toContain('propertySetter');
    expect(assign('python', 'class B:\n    @property\n    def v(self):\n        return 1\n\n    def m(self):\n        self.v = 1\n', 'self.v')).toMatchObject({ propertySetter: true });
    expect(assign('python', 'class B:\n    def m(self):\n        self.w = 1\n', 'self.w')).toMatchObject({ propertySetter: false, unresolved: [] });
    expect(assign('python', 'def f(o):\n    o.v = 1\n', 'o.v').unresolved).toContain('propertySetter');
    expect(assign('ruby', 'def f\n  self.v = 1\nend\n', 'self.v')).toMatchObject({ propertySetter: true });
    expect(assign('ruby', 'def f\n  @v = 1\nend\n', '@v')).toMatchObject({ propertySetter: false });
  });

  it('a name copied into a Python class body is an idiom, not a typo', () => {
    expect(lines('python', 'limit = 1\n\nclass C:\n    limit = limit\n')).toEqual([]);
    const rec = concepts(parse('python', 'class C:\n    limit = limit\n'), 'python', 'Assign')[0];
    expect(rec).toMatchObject({ inClassBody: true });
    expect(lines('python', 'limit = 1\nlimit = limit\n')).toEqual([2]);
  });

  it('literal operands are a deliberate constant, not a typo', () => {
    expect(lines('javascript', 'while (1 === 1) {}\n')).toEqual([]);
    expect(lines('python', 'x = True == True\n')).toEqual([]);
    expect(lines('ruby', 'x = nil == nil\n')).toEqual([]);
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

  it.each(files)('%s', (file) => {
    const language = LANGUAGE_OF[path.extname(file).slice(1)];
    const text = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
    expect(lines(language, text)).toEqual(expected[file]);
  });
});

describe('catalogue: alsoConcepts', () => {
  const tmpDirs = [];
  afterEach(() => {
    for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  const emptyModel = (family, languages) => ({
    family, version: 1, languages, ormQueries: [], asyncApis: [], blockingCalls: [], collectionMutators: [], copyIdioms: [],
    intentSignals: { comments: [], intentNames: [], valueErrorTypes: [], cleanupCalls: [], noSideEffects: [], fireAndForget: [] },
  });

  const toyRule = (over) => ({
    id: 'logic/toy', theme: 'logic', category: 'correctness', severity: 'warning', concept: 'Assign',
    where: [], unless: [], needs: 'name', message: 'A toy rule for the catalogue tests.', fix: 'Nothing to fix here.',
    replacesSmells: [], source: 'original', licence: 'original', ...over,
  });

  function load(over) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap016-'));
    tmpDirs.push(tmp);
    fs.mkdirSync(path.join(tmp, 'rules'));
    fs.mkdirSync(path.join(tmp, 'models'));
    fs.writeFileSync(path.join(tmp, 'rules', 'logic.json'), JSON.stringify({ theme: 'logic', version: 1, rules: [toyRule(over)] }));
    fs.writeFileSync(path.join(tmp, 'models', 'js.json'), JSON.stringify(emptyModel('js', ['javascript'])));
    fs.writeFileSync(path.join(tmp, 'maturity.json'), JSON.stringify({ version: 1, entries: [] }));
    return loadAntipatternCatalogue({ rulesDir: path.join(tmp, 'rules'), modelsDir: path.join(tmp, 'models'), maturityPath: path.join(tmp, 'maturity.json') });
  }

  it('a rule matches records of its concept and of each alsoConcepts kind', () => {
    const cat = load({ alsoConcepts: ['Compare'], where: [{ field: 'left', op: 'eqField', other: 'right' }] });
    const r = cat.byId.get('logic/toy');
    expect(r.matches({ kind: 'Assign', left: 'a', right: 'a', unresolved: [] })).toBe(true);
    expect(r.matches({ kind: 'Compare', left: 'a', right: 'a', unresolved: [] })).toBe(true);
    expect(r.matches({ kind: 'Call', left: 'a', right: 'a', unresolved: [] })).toBe(false);
    expect(cat.rulesFor('Compare')).toContain(r);
  });

  it('a predicate field must belong to one of the rule\'s concepts', () => {
    expect(() => load({ alsoConcepts: ['Compare'], where: [{ field: 'callee', op: 'exists' }] })).toThrow(/not a field of Assign or Compare/);
    expect(() => load({ alsoConcepts: ['Compare'], unless: [{ field: 'inSetter', op: 'eq', value: true }] })).not.toThrow();
  });

  it('alsoConcepts may not repeat the rule\'s concept', () => {
    expect(() => load({ alsoConcepts: ['Assign'] })).toThrow(AntipatternCatalogueError);
  });
});
