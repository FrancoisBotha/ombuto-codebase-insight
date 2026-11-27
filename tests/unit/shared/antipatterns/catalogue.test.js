// XLAP-005 (epic 41 §3.3): anti-pattern rule catalogue, library models and
// maturity — their JSON schemas (checked with schemaCheck), the loader that
// compiles rules and indexes them by concept kind, and the versions that are
// part of the stored extractor version.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateAgainstSchema } from '../../../../src/shared/security/schemaCheck.js';
import {
  RULES_DIR,
  MODELS_DIR,
  MATURITY_PATH,
  THEMES,
  MATURITY_LEVELS,
  loadSchemas,
  loadAntipatternCatalogue,
  AntipatternCatalogueError,
} from '../../../../src/shared/antipatterns/catalogue.js';
import { CONCEPT_KINDS } from '../../../../src/shared/antipatterns/concepts/index.js';
import {
  EXTRACTOR_VERSION,
  ANTIPATTERN_CATALOGUE_VERSION,
  extractorVersion,
} from '../../../../src/worker/extractVersion.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const AP = path.join(root, 'src/shared/antipatterns');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

const tmpDirs = [];
afterEach(() => {
  for (const d of tmpDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const emptyModel = (family, languages) => ({
  family,
  version: 1,
  languages,
  ormQueries: [],
  asyncApis: [],
  blockingCalls: [],
  collectionMutators: [],
  copyIdioms: [],
  intentSignals: { comments: [], intentNames: [], valueErrorTypes: [], cleanupCalls: [], noSideEffects: [], fireAndForget: [] },
});

const rule = (over = {}) => ({
  id: 'async/floating-promise',
  theme: 'async',
  category: 'reliability',
  severity: 'warning',
  concept: 'Call',
  where: [
    { field: 'position', op: 'eq', value: 'statement' },
    { field: 'callee', op: 'inModel', model: 'asyncApis' },
  ],
  unless: [{ field: 'awaited', op: 'eq', value: true }],
  needs: 'resolved',
  message: 'The promise is dropped, so its errors vanish and its work may be cut off.',
  fix: 'Await the call, return it, or mark it with void when it is meant to run detached.',
  replacesSmells: [],
  source: 'original',
  licence: 'original',
  ...over,
});

/** Writes a catalogue tree to a temp dir; returns loader options. */
function tempTree({ rules = { 'async.json': { theme: 'async', version: 1, rules: [rule()] } }, models, maturity } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap005-'));
  tmpDirs.push(dir);
  const rulesDir = path.join(dir, 'rules');
  const modelsDir = path.join(dir, 'models');
  fs.mkdirSync(rulesDir);
  fs.mkdirSync(modelsDir);
  const write = (p, v) => fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  for (const [f, v] of Object.entries(rules)) write(path.join(rulesDir, f), v);
  const m = models ?? {
    'js.json': { ...emptyModel('js', ['javascript', 'typescript', 'tsx']), asyncApis: ['fetch', 'fs.promises.*'] },
    'python.json': emptyModel('python', ['python']),
  };
  for (const [f, v] of Object.entries(m)) write(path.join(modelsDir, f), v);
  const maturityPath = path.join(dir, 'maturity.json');
  write(maturityPath, maturity ?? { version: 1, entries: [] });
  return { rulesDir, modelsDir, maturityPath };
}

const loadErr = (opts) => {
  try {
    loadAntipatternCatalogue(opts);
  } catch (err) {
    return err;
  }
  throw new Error('expected the loader to throw');
};

describe('AC1: schemas validate with schemaCheck; invalid files fail clearly', () => {
  it('the three schemas exist and use only keywords schemaCheck supports', () => {
    const { catalogue, model, maturity } = loadSchemas();
    for (const s of [catalogue, model, maturity]) {
      expect(() => validateAgainstSchema({}, s)).not.toThrow();
    }
    expect(fs.existsSync(path.join(AP, 'catalogue.schema.json'))).toBe(true);
    expect(fs.existsSync(path.join(AP, 'model.schema.json'))).toBe(true);
    expect(fs.existsSync(path.join(AP, 'maturity.schema.json'))).toBe(true);
  });

  it('every bundled rule, model and maturity file is valid', () => {
    const { catalogue, model, maturity } = loadSchemas();
    const ruleFiles = fs.readdirSync(RULES_DIR).filter((f) => f.endsWith('.json'));
    expect(ruleFiles.map((f) => f.replace(/\.json$/, '')).sort()).toEqual([...THEMES].sort());
    for (const f of ruleFiles) expect(validateAgainstSchema(readJson(path.join(RULES_DIR, f)), catalogue), f).toEqual([]);
    const modelFiles = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith('.json'));
    expect(modelFiles.sort()).toEqual(['js.json', 'python.json', 'ruby.json']);
    for (const f of modelFiles) expect(validateAgainstSchema(readJson(path.join(MODELS_DIR, f)), model), f).toEqual([]);
    expect(validateAgainstSchema(readJson(MATURITY_PATH), maturity)).toEqual([]);
    expect(() => loadAntipatternCatalogue()).not.toThrow();
  });

  it('a rule missing a required field fails with the file, the rule and the field', () => {
    const r = rule();
    delete r.fix;
    const err = loadErr(tempTree({ rules: { 'async.json': { theme: 'async', version: 1, rules: [r] } } }));
    expect(err).toBeInstanceOf(AntipatternCatalogueError);
    expect(err.message).toMatch(/async\.json/);
    expect(err.message).toMatch(/missing required property "fix"/);
  });

  it('a bad enum value names the allowed values', () => {
    const err = loadErr(tempTree({ rules: { 'async.json': { theme: 'async', version: 1, rules: [rule({ severity: 'info' })] } } }));
    expect(err.message).toMatch(/severity: must be one of warning, error/);
  });

  it('a file that is not JSON is named', () => {
    const err = loadErr(tempTree({ rules: { 'async.json': '{ nope' } }));
    expect(err.message).toMatch(/async\.json: not valid JSON/);
  });

  it('a rule file named after another theme, or a rule of another theme, fails', () => {
    const err = loadErr(tempTree({ rules: { 'logic.json': { theme: 'async', version: 1, rules: [rule()] } } }));
    expect(err.message).toMatch(/theme "async" does not match the file name logic\.json/);
    const err2 = loadErr(tempTree({ rules: { 'logic.json': { theme: 'logic', version: 1, rules: [rule()] } } }));
    expect(err2.message).toMatch(/rule async\/floating-promise: theme "async" is not the file's theme "logic"/);
  });

  it('a rule id must start with its theme', () => {
    const err = loadErr(tempTree({ rules: { 'async.json': { theme: 'async', version: 1, rules: [rule({ id: 'logic/floating-promise' })] } } }));
    expect(err.message).toMatch(/rule logic\/floating-promise: id must start with "async\/"/);
  });

  it('duplicate rule ids fail', () => {
    const err = loadErr(tempTree({ rules: { 'async.json': { theme: 'async', version: 1, rules: [rule(), rule()] } } }));
    expect(err.message).toMatch(/duplicate rule id "async\/floating-promise"/);
  });

  it('a predicate on a field the concept does not have fails', () => {
    const err = loadErr(tempTree({ rules: { 'async.json': { theme: 'async', version: 1, rules: [rule({ where: [{ field: 'isAsink', op: 'eq', value: true }] })] } } }));
    expect(err.message).toMatch(/field "isAsink" is not a field of Call/);
  });

  it('an invalid regex in a predicate fails', () => {
    const err = loadErr(tempTree({ rules: { 'async.json': { theme: 'async', version: 1, rules: [rule({ where: [{ field: 'callee', op: 'matches', value: '(' }] })] } } }));
    expect(err.message).toMatch(/not a valid regular expression/);
  });

  it('an invalid model file fails with its file name', () => {
    const bad = emptyModel('js', ['javascript']);
    delete bad.asyncApis;
    const err = loadErr(tempTree({ models: { 'js.json': bad } }));
    expect(err.message).toMatch(/js\.json: \$: missing required property "asyncApis"/);
  });

  it('two model files claiming one language fail', () => {
    const err = loadErr(tempTree({ models: { 'js.json': emptyModel('js', ['javascript']), 'ts.json': emptyModel('ts', ['javascript']) } }));
    expect(err.message).toMatch(/language "javascript" is claimed by two model files/);
  });

  it('an invalid maturity level fails', () => {
    const err = loadErr(tempTree({ maturity: { version: 1, entries: [{ rule: 'async/floating-promise', language: 'javascript', maturity: 'shown' }] } }));
    expect(err.message).toMatch(/maturity\.json: \$\.entries\[0\]\.maturity: must be one of audit, warning, default/);
  });

  it('maturity for an unknown rule, an unmodelled language or a repeated pair fails', () => {
    const e1 = loadErr(tempTree({ maturity: { version: 1, entries: [{ rule: 'async/nope', language: 'javascript', maturity: 'warning' }] } }));
    expect(e1.message).toMatch(/unknown rule "async\/nope"/);
    const e2 = loadErr(tempTree({ maturity: { version: 1, entries: [{ rule: 'async/floating-promise', language: 'cobol', maturity: 'warning' }] } }));
    expect(e2.message).toMatch(/language "cobol" has no library model/);
    const pair = { rule: 'async/floating-promise', language: 'javascript', maturity: 'warning' };
    const e3 = loadErr(tempTree({ maturity: { version: 1, entries: [pair, { ...pair, maturity: 'default' }] } }));
    expect(e3.message).toMatch(/duplicate maturity for async\/floating-promise × javascript/);
  });
});

describe('AC2: rule fields and per rule × language maturity', () => {
  it('the catalogue schema requires every rule field from §3.3', () => {
    const { catalogue } = loadSchemas();
    expect([...catalogue.$defs.rule.required].sort()).toEqual(
      ['id', 'theme', 'category', 'severity', 'concept', 'where', 'unless', 'needs', 'message', 'fix', 'replacesSmells', 'source', 'licence'].sort(),
    );
    const p = catalogue.$defs.rule.properties;
    expect(p.category.enum).toEqual(['correctness', 'reliability', 'performance']);
    expect(p.severity.enum).toEqual(['warning', 'error']);
    expect(p.needs.enum).toEqual(['resolved', 'name']);
    const deref = (s) => (s.$ref ? catalogue.$defs[s.$ref.replace('#/$defs/', '')] : s);
    expect(deref(p.concept).enum).toEqual([...CONCEPT_KINDS]);
    expect(deref(p.theme).enum).toEqual([...THEMES]);
  });

  it('a loaded rule carries all its fields', () => {
    const cat = loadAntipatternCatalogue(tempTree());
    const r = cat.byId.get('async/floating-promise');
    for (const k of ['id', 'theme', 'category', 'severity', 'concept', 'where', 'unless', 'needs', 'message', 'fix', 'replacesSmells', 'source', 'licence']) {
      expect(r).toHaveProperty(k);
    }
  });

  it('maturity levels are audit, warning and default', () => {
    expect([...MATURITY_LEVELS]).toEqual(['audit', 'warning', 'default']);
    expect(loadSchemas().maturity.$defs.entry.properties.maturity.enum).toEqual(['audit', 'warning', 'default']);
  });

  it('maturity is per rule × language and defaults to audit', () => {
    const cat = loadAntipatternCatalogue(tempTree({
      maturity: { version: 1, entries: [{ rule: 'async/floating-promise', language: 'typescript', maturity: 'warning' }] },
    }));
    expect(cat.maturityOf('async/floating-promise', 'typescript')).toBe('warning');
    expect(cat.maturityOf('async/floating-promise', 'javascript')).toBe('audit');
    expect(cat.maturityOf('async/floating-promise', 'python')).toBe('audit');
    expect(cat.maturityOf('async/unknown', 'python')).toBe('audit');
  });

  it('the bundled maturity file promotes nothing yet', () => {
    const cat = loadAntipatternCatalogue();
    for (const r of cat.rules) for (const l of cat.languages) expect(cat.maturityOf(r.id, l)).toBe('audit');
  });
});

describe('AC3: compiled rules indexed by concept kind; versions in the extractor version', () => {
  const twoRules = () => tempTree({
    rules: {
      'async.json': { theme: 'async', version: 1, rules: [rule()] },
      'logic.json': {
        theme: 'logic',
        version: 2,
        rules: [rule({
          id: 'logic/self-assign-or-compare',
          theme: 'logic',
          category: 'correctness',
          concept: 'Compare',
          needs: 'name',
          where: [{ field: 'left', op: 'eqField', other: 'right' }],
          unless: [{ any: [{ field: 'operator', op: 'in', value: ['!==', '!='] }, { not: { field: 'left', op: 'exists' } }] }],
        })],
      },
    },
  });

  it('indexes rules by every concept kind', () => {
    const cat = loadAntipatternCatalogue(twoRules());
    expect([...cat.byConcept.keys()].sort()).toEqual([...CONCEPT_KINDS].sort());
    expect(cat.byConcept.get('Call').map((r) => r.id)).toEqual(['async/floating-promise']);
    expect(cat.byConcept.get('Compare').map((r) => r.id)).toEqual(['logic/self-assign-or-compare']);
    expect(cat.byConcept.get('Loop')).toEqual([]);
    expect(cat.rulesFor('Call')).toBe(cat.byConcept.get('Call'));
  });

  it('compiled where / unless / needs decide a match, with model references', () => {
    const cat = loadAntipatternCatalogue(twoRules());
    const r = cat.byId.get('async/floating-promise');
    const call = (over = {}) => ({ kind: 'Call', language: 'javascript', position: 'statement', callee: 'fetch', awaited: false, resolution: 'resolved', unresolved: [], ...over });
    expect(r.matches(call())).toBe(true);
    expect(r.matches(call({ callee: 'fs.promises.readFile' }))).toBe(true); // model glob
    expect(r.matches(call({ callee: 'log' }))).toBe(false); // not in model
    expect(r.matches(call({ position: 'assigned' }))).toBe(false); // where fails
    expect(r.matches(call({ awaited: true }))).toBe(false); // unless excuses
    expect(r.matches(call({ resolution: 'name' }))).toBe(false); // needs resolved
    expect(r.matches(call({ language: 'python' }))).toBe(false); // python model has no asyncApis
  });

  it('uncertainty means silence: an unresolved field never produces a match', () => {
    const cat = loadAntipatternCatalogue(twoRules());
    const r = cat.byId.get('async/floating-promise');
    const base = { kind: 'Call', language: 'javascript', position: 'statement', callee: 'fetch', awaited: false, resolution: 'resolved' };
    expect(r.matches({ ...base, unresolved: ['callee'] })).toBe(false);
    expect(r.matches({ ...base, unresolved: ['awaited'] })).toBe(false); // an unknown excuse also silences
    expect(r.matches({ ...base, language: 'ruby', unresolved: [] })).toBe(false); // no model for the language
  });

  it('combinators and field comparison compile', () => {
    const cat = loadAntipatternCatalogue(twoRules());
    const r = cat.byId.get('logic/self-assign-or-compare');
    const cmp = (over) => ({ kind: 'Compare', language: 'python', operator: '==', left: 'a', right: 'a', unresolved: [], ...over });
    expect(r.matches(cmp())).toBe(true);
    expect(r.matches(cmp({ right: 'b' }))).toBe(false);
    expect(r.matches(cmp({ operator: '!=' }))).toBe(false); // NaN idiom excused
  });

  it('within checks the enclosing records the engine supplies', () => {
    const cat = loadAntipatternCatalogue(tempTree({
      rules: { 'performance.json': { theme: 'performance', version: 1, rules: [rule({ id: 'performance/x', theme: 'performance', category: 'performance', where: [{ within: 'Loop', where: [{ field: 'loopKind', op: 'ne', value: 'while' }] }], unless: [] })] } },
    }));
    const r = cat.byId.get('performance/x');
    const rec = { kind: 'Call', language: 'javascript', resolution: 'resolved', unresolved: [] };
    expect(r.matches(rec, { enclosing: () => [{ kind: 'Loop', loopKind: 'for-of', unresolved: [] }] })).toBe(true);
    expect(r.matches(rec, { enclosing: () => [{ kind: 'Loop', loopKind: 'while', unresolved: [] }] })).toBe(false);
    expect(r.matches(rec, { enclosing: () => [] })).toBe(false);
    expect(r.matches(rec)).toBe(false); // no enclosing info → silent
  });

  it('exposes catalogue, model and maturity versions', () => {
    const cat = loadAntipatternCatalogue(twoRules());
    expect(cat.versions.catalogue).toMatch(/^async@1\+logic@2:[0-9a-f]{12}$/);
    expect(cat.versions.models).toMatch(/^js@1\+python@1:[0-9a-f]{12}$/);
    expect(cat.versions.maturity).toMatch(/^maturity@1:[0-9a-f]{12}$/);
    expect(cat.version).toBe(`rules:${cat.versions.catalogue};models:${cat.versions.models};maturity:${cat.versions.maturity}`);
  });

  it('a change to a rule, a model or maturity changes the version', () => {
    const base = loadAntipatternCatalogue(tempTree()).version;
    const r2 = loadAntipatternCatalogue(tempTree({ rules: { 'async.json': { theme: 'async', version: 1, rules: [rule({ severity: 'error' })] } } })).version;
    const m2 = loadAntipatternCatalogue(tempTree({ models: { 'js.json': { ...emptyModel('js', ['javascript', 'typescript', 'tsx']), asyncApis: ['fetch'] }, 'python.json': emptyModel('python', ['python']) } })).version;
    const t2 = loadAntipatternCatalogue(tempTree({ maturity: { version: 1, entries: [{ rule: 'async/floating-promise', language: 'javascript', maturity: 'warning' }] } })).version;
    expect(new Set([base, r2, m2, t2]).size).toBe(4);
  });

  it('the stored extractor version includes the anti-pattern version', () => {
    expect(ANTIPATTERN_CATALOGUE_VERSION).toBe(loadAntipatternCatalogue().version);
    expect(EXTRACTOR_VERSION).toContain(`+antipatterns:${ANTIPATTERN_CATALOGUE_VERSION}`);
    expect(extractorVersion(undefined, undefined, 'changed')).not.toBe(EXTRACTOR_VERSION);
  });
});
