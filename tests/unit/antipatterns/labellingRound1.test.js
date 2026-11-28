// XLAP-018 (epic 41 §3.5): labelling round 1 and the rule fixes it found.
//
// scripts/antipatterns/labels/runs/round-1.json records the round: the
// corpus (with the Rails and Python ORM apps and how each was obtained), the
// number of findings sampled, the two reviewers, and every false-positive
// idiom seen with the fix and regression fixture that now keeps it silent.
// The label files hold ids and labels only (NFR-076). The epic's §13 holds
// the round-1 report per rule × language.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue } from '../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../src/shared/antipatterns/engine.js';
import { concepts, exportFacts } from '../../../src/shared/antipatterns/concepts/index.js';
import { validateLabelFile, readLabelDir, collectLabels } from '../../../src/shared/antipatterns/gates.js';
import { isNonProductionPath, pipInstallDirs, computeAntipatternFindings } from '../../../src/worker/transform/antipatternFindings.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const LABELS_DIR = path.join(root, 'scripts/antipatterns/labels');
const ROUND_PATH = path.join(LABELS_DIR, 'runs/round-1.json');
const EPIC = path.join(root, 'docs/Epics/epic_41_CROSS_LANGUAGE_ANTI_PATTERNS.md');
const FLOATING = 'async/floating-promise';

const readRound = () => JSON.parse(fs.readFileSync(ROUND_PATH, 'utf8'));
const HEX40 = /^[0-9a-f]{40}$/;

let grammars;
let catalogue;
const trees = [];

beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  catalogue = loadAntipatternCatalogue({ includeRemoved: true }); // XLAP-019 removed this rule from some languages; its fixtures stay the record
});

afterAll(() => {
  for (const t of trees.splice(0)) t.delete();
});

function parse(language, text) {
  const tree = grammars.parse(language, text);
  trees.push(tree);
  return tree;
}

const lines = (language, text, rule = FLOATING) =>
  matchBlob({ tree: parse(language, text), language, path: `src/sample.${language}`, text, catalogue })
    .filter((r) => r.rule_id === rule)
    .map((r) => r.start_line);

describe('AC1: the round-1 corpus', () => {
  const NAMED = ['ombuto-codebase-insight', 'librechat', 'jefffinance', 'jeff-seo', 'oshili-doc', 'ombuto-opportunity-solution-tree'];

  it('is recorded for XLAP-018 round 1', () => {
    const r = readRound();
    expect(r).toMatchObject({ kind: 'insight-antipattern-labelling-round', version: 1, ticket: 'XLAP-018', round: 1 });
  });

  it('lists every named repository, a Rails app and a Python ORM app', () => {
    const { corpus } = readRound();
    const names = corpus.map((c) => c.repo);
    for (const n of NAMED) expect(names).toContain(n);
    expect(corpus.filter((c) => c.role === 'rails')).toHaveLength(1);
    expect(corpus.filter((c) => c.role === 'python-orm')).toHaveLength(1);
  });

  it('ran every corpus repo, the Rails app and the Python ORM app included', () => {
    for (const c of readRound().corpus) expect(c.status, c.repo).toBe('run');
    const orm = readRound().corpus.find((c) => c.role === 'python-orm');
    expect(orm.note, 'names the ORM it uses').toMatch(/SQLAlchemy|Django|FastAPI/);
  });

  it('labelled findings from the Python ORM app', () => {
    const orm = readRound().corpus.find((c) => c.role === 'python-orm');
    const { labels } = collectLabels(readLabelDir(LABELS_DIR));
    expect(labels.filter((l) => l.repo === orm.repo && l.language === 'python').length).toBeGreaterThan(0);
  });

  it('records the head analysed for each repo that was run, and why any other was not', () => {
    for (const c of readRound().corpus) {
      expect(['run', 'not-run']).toContain(c.status);
      if (c.status === 'run') {
        expect(c.head, c.repo).toMatch(HEX40);
        expect(typeof c.findings, c.repo).toBe('object');
      } else expect(c.reason, c.repo).toMatch(/\S{10,}/);
    }
  });

  it('clones nothing without the owner\'s written approval: every repo is local or names its approval', () => {
    for (const c of readRound().corpus) {
      expect(c.status === 'run' ? ['local', 'cloned'] : ['none'], c.repo).toContain(c.source);
      if (c.source === 'cloned') expect(c.approval, c.repo).toMatch(/ticket notes/i);
    }
  });
});

describe('AC2: two reviewers label each sampled finding, and the labels are committed', () => {
  it('names two different reviewers, each with a committed label file', () => {
    const { reviewers } = readRound();
    expect(new Set(reviewers).size).toBe(2);
    for (const r of reviewers) expect(fs.existsSync(path.join(LABELS_DIR, `${r}.json`)), r).toBe(true);
  });

  it('every committed label file is valid and holds ids and labels only', () => {
    const files = readLabelDir(LABELS_DIR);
    expect(files.length).toBeGreaterThanOrEqual(2);
    for (const f of files) expect(validateLabelFile(f.value), f.file).toEqual([]);
  });

  it('both reviewers labelled the same sampled findings, all of them', () => {
    const round = readRound();
    const { labels } = collectLabels(readLabelDir(LABELS_DIR));
    const key = (l) => `${l.rule}\u0000${l.repo}\u0000${l.fingerprint}`;
    const sets = round.reviewers.map((r) => new Set(labels.filter((l) => l.reviewer === r).map(key)));
    expect(round.sampled).toBeGreaterThan(0);
    for (const s of sets) expect(s.size).toBe(round.sampled);
    expect([...sets[0]].sort()).toEqual([...sets[1]].sort());
  });

  it('each reviewer answered the message / worst-3 review for every labelled rule × language', () => {
    const round = readRound();
    const { labels, reviews } = collectLabels(readLabelDir(LABELS_DIR));
    for (const reviewer of round.reviewers) {
      const pairs = new Set(labels.filter((l) => l.reviewer === reviewer).map((l) => `${l.rule} ${l.language}`));
      const answered = new Set(reviews.filter((r) => r.reviewer === reviewer).map((r) => `${r.rule} ${r.language}`));
      for (const p of pairs) expect(answered.has(p), `${reviewer}: ${p}`).toBe(true);
    }
  });
});

describe('AC3: every false-positive idiom seen has an unless predicate or model entry and a regression fixture', () => {
  it('every idiom behind a FALSE_POSITIVE label is in the round record with its fix and fixture', () => {
    const { idioms, openIdioms = [] } = readRound();
    const recorded = new Map(idioms.map((i) => [`${i.rule} ${i.idiom}`, i]));
    const open = new Set(openIdioms.map((i) => `${i.rule} ${i.idiom}`));
    const { labels } = collectLabels(readLabelDir(LABELS_DIR));
    // Round 1's reviewers only: later rounds record their own idioms (XLAP-019 runs/round-2.json).
    const reviewers = new Set(readRound().reviewers);
    const seen = new Set(labels.filter((l) => l.label === 'FALSE_POSITIVE' && reviewers.has(l.reviewer)).map((l) => `${l.rule} ${l.idiom}`));
    expect(seen.size).toBeGreaterThan(0);
    for (const s of seen) expect(recorded.has(s) || open.has(s), s).toBe(true);
    // Every idiom seen in round 1 is fixed: none is left open.
    expect(openIdioms).toEqual([]);
    // An idiom left open must say why no per-file predicate can excuse it,
    // and that the rule stays audit while it is open.
    for (const i of openIdioms) {
      expect(recorded.has(`${i.rule} ${i.idiom}`), i.idiom).toBe(false);
      expect(i.reason, i.idiom).toMatch(/\S{10,}/);
      expect(i.followUp, i.idiom).toMatch(/\S{10,}/);
      for (const l of catalogue.languages) expect(catalogue.maturityOf(i.rule, l)).toBe('audit');
    }
    for (const i of idioms) {
      expect(['unless', 'model', 'path'], i.idiom).toContain(i.fix);
      expect(i.change, i.idiom).toMatch(/\S{10,}/);
      expect(fs.existsSync(path.join(root, i.fixture)), i.fixture).toBe(true);
    }
  });

  it('each recorded fixture is a regression fixture that expects no finding', () => {
    for (const i of readRound().idioms) {
      const dir = path.dirname(path.join(root, i.fixture));
      const expectedPath = path.join(dir, 'expected.json');
      if (!fs.existsSync(expectedPath)) continue; // path fixtures are checked below
      const expected = JSON.parse(fs.readFileSync(expectedPath, 'utf8'));
      expect(path.basename(i.fixture)).toMatch(/^regression\./);
      expect(expected[path.basename(i.fixture)], i.fixture).toEqual([]);
    }
  });

  describe('callee-catches-errors: the same-file async callee guards every await with a catch that does not rethrow', () => {
    it('JS: the Call record marks it', () => {
      const text = [
        'async function save() {',
        '  try { await api.write(); } catch (e) { console.error(e); }',
        '}',
        'async function load() { await api.read(); }',
        'export function run() { save(); load(); }',
      ].join('\n');
      const calls = concepts(parse('javascript', text), 'javascript', 'Call').filter((c) => c.callee === 'save' || c.callee === 'load');
      const by = Object.fromEntries(calls.map((c) => [c.callee, c.calleeHandlesErrors]));
      expect(by).toEqual({ save: true, load: false });
    });

    it.each([
      ['a JHipster-style arrow retrieve', 'export function setup(id) {\n  const retrieve = async (x) => {\n    try {\n      await svc.find(x);\n    } catch (error) {\n      alerts.show(error);\n    }\n  };\n  retrieve(id);\n}\n'],
      ['a this-method that catches', 'class A {\n  async save() {\n    try { await this.api.write(); } catch (e) { this.error = e; }\n  }\n  touch() {\n    this.save();\n  }\n}\n'],
    ])('JS: silent for %s', (_what, text) => {
      expect(lines('javascript', text)).toEqual([]);
    });

    it.each([
      ['an await outside the try', 'async function save() {\n  await api.prepare();\n  try { await api.write(); } catch (e) { log(e); }\n}\nexport function run() {\n  save();\n}\n', [6]],
      ['a catch that rethrows', 'async function save() {\n  try { await api.write(); } catch (e) { throw new Error(e); }\n}\nexport function run() {\n  save();\n}\n', [5]],
      ['a returned promise the catch cannot see', 'async function save() {\n  try { await api.prepare(); } catch (e) { log(e); }\n  return api.write();\n}\nexport function run() {\n  save();\n}\n', [6]],
      ['a try with only finally','async function save() {\n  try { await api.write(); } finally { done(); }\n}\nexport function run() {\n  save();\n}\n', [5]],
    ])('JS: still fires for %s', (_what, text, want) => {
      expect(lines('javascript', text)).toEqual(want);
    });
  });

  describe('callee-never-awaits: the same-file async callee awaits nothing itself', () => {
    it('JS: the Call record marks it (an empty body is a stub, not evidence)', () => {
      const text = [
        'async function a() { send(); }',
        'async function b() { await send(); }',
        'const c = async () => await send();',
        'async function d() {}',
        'export function run() { a(); b(); c(); d(); }',
      ].join('\n');
      const calls = concepts(parse('javascript', text), 'javascript', 'Call').filter((x) => ['a', 'b', 'c', 'd'].includes(x.callee));
      expect(Object.fromEntries(calls.map((x) => [x.callee, x.calleeAwaits]))).toEqual({ a: false, b: true, c: true, d: null });
    });

    it('JS: silent for a method that sends and returns', () => {
      const text = ['class M {', '  async add(d) {', '    this.items.push(d);', '    this.send(d);', '  }', '  on(d) {', '    this.add(d);', '  }', '}'].join('\n');
      expect(lines('javascript', text)).toEqual([]);
    });

    it('JS: still fires when the callee hands on a promise it started (LibreChat initEncoding)', () => {
      const text = [
        'class T {',
        '  async init(k) {',
        '    if (this.loading[k]) return this.loading[k];',
        '    this.loading[k] = (async () => { this.cache[k] = await load(k); })();',
        '    return this.loading[k];',
        '  }',
        '  count(k) {',
        '    this.init(k);',
        '  }',
        '}',
      ].join('\n');
      expect(lines('javascript', text)).toEqual([8]);
    });

    it('JS: still fires when the callee awaits', () => {
      const text = ['class M {', '  async add(d) {', '    await this.send(d);', '  }', '  on(d) {', '    this.add(d);', '  }', '}'].join('\n');
      expect(lines('javascript', text)).toEqual([6]);
    });
  });

  describe('promise-chain-handled: a .then / .catch on a modelled async API', () => {
    it.each([
      ['javascript', "import fs from 'fs/promises';\nexport async function f(p) {\n  fs.unlink(p).catch(() => {});\n}\n"],
      ['typescript', "import * as fs from 'fs/promises';\nexport async function f(p: string) {\n  fs.unlink(p).then(() => 1, () => 0);\n}\n"],
    ])('%s: silent', (language, text) => {
      expect(lines(language, text)).toEqual([]);
    });

    it('a bare modelled call still fires', () => {
      expect(lines('javascript', "import fs from 'fs/promises';\nexport async function f(p) {\n  fs.unlink(p);\n}\n")).toEqual([3]);
    });
  });

  describe('invalidate-queries-never-rejects: Promise.all over library calls that resolve even on failure', () => {
    it('JS: the Call record lists the combined calls', () => {
      const text = 'export function f(q, x) {\n  Promise.all([q.invalidateQueries(["a"]), fetch("/"), x]);\n}\n';
      const call = concepts(parse('javascript', text), 'javascript', 'Call').find((c) => c.callee === 'Promise.all');
      expect(call.combinedCalls).toEqual(['invalidateQueries', 'fetch', '?']);
    });

    it.each(['javascript', 'typescript'])('%s: silent when every combined call never rejects', (language) => {
      expect(lines(language, 'export function f(q) {\n  Promise.all([q.invalidateQueries(["a"]), q.refetchQueries(["b"])]);\n}\n')).toEqual([]);
    });

    it('still fires when one combined call can reject', () => {
      expect(lines('javascript', 'export function f(q) {\n  Promise.all([q.invalidateQueries(["a"]), fetch("/x")]);\n}\n')).toEqual([2]);
    });
  });

  describe('callee-never-rejects: the callee awaits only other files\' exports that never reject', () => {
    const WRAPPERS = [
      'async function call(fn, fallback) {',
      '  try { return (await fn()) ?? fallback; } catch (e) { return fallback; }',
      '}',
      'async function raw(fn) { return await fn(); }',
      'export const viaCall = (x) => call(x, null);',
      'export const viaThen = (p) => p.then((r) => r, () => null);',
      'export const viaCatch = (p) => p.catch(() => null);',
      'export const none = () => Promise.resolve(null);',
      'export function guarded(x) {',
      '  if (!x) return Promise.resolve([]);',
      '  return call(x, []);',
      '}',
      'export async function own(x) { try { await x(); } catch { return false; } return true; }',
      'export const bare = (x) => x();',
      'export const viaRaw = (x) => raw(x);',
      'export async function rethrows(x) { try { await x(); } catch (e) { throw e; } }',
      'export const half = (p) => p.then((r) => r);',
      // A call in the condition of the returned value is not handed on (getRepoPreferences).
      'export async function prefs(x) {',
      '  if (!x) return null;',
      '  try { const v = await x(); return v && !Array.isArray(v) ? v : null; } catch { return null; }',
      '}',
      'export async function handsOn(x) { try { await x(); } catch { return null; } return x.next(); }',
      'const local = () => Promise.resolve(1);',
      // Returns no promise at all: no fact.
      'export function plain(x) { if (x) return 1; return null; }',
      'export const one = () => 1;',
    ].join('\n');

    it.each(['javascript', 'typescript'])('%s: exportFacts lists the exports whose promise never rejects', (language) => {
      const facts = exportFacts(parse(language, WRAPPERS), language);
      expect([...facts.neverRejects].sort()).toEqual(['guarded', 'none', 'own', 'prefs', 'viaCall', 'viaCatch', 'viaThen']);
    });

    it('exportFacts is empty for languages without the fact (Python, Ruby)', () => {
      expect(exportFacts(parse('python', 'def f():\n    pass\n'), 'python')).toEqual({ neverRejects: [] });
    });

    it('JS: the Call record lists the relative imports the same-file async callee awaits outside a catch', () => {
      const text = [
        "import { a, b } from './data.js';",
        "import { c } from 'pkg';",
        'async function one() { await a(); }',
        'async function two() { try { await b(); } catch (e) { log(e); } await a(); }',
        'async function three() { await one(); await b(); }',
        'async function four() { await a(); await c(); }',
        'async function five() { await a(); await this.x(); }',
        'async function six() { await a(); return b(); }',
        'async function seven(list) { await Promise.all(list.map(async (e) => await b(e))); }',
        'async function eight() { const p = a(); log(); await p; }',
        'async function nine() { let p = a(); await p; }',
        'export function run() { one(); two(); three(); four(); five(); six(); seven([]); eight(); nine(); }',
      ].join('\n');
      const calls = concepts(parse('javascript', text), 'javascript', 'Call').filter((c) => c.enclosingFunction === 'run');
      const by = Object.fromEntries(calls.map((c) => [c.callee, c.awaitedImports]));
      const imp = (name) => ({ module: './data.js', name });
      expect(by).toEqual({
        one: [imp('a')],
        two: [imp('a')],
        three: [imp('a'), imp('b')],
        four: null,
        five: null,
        six: null,
        seven: [imp('b')],
        eight: [imp('a')],
        nine: null,
      });
    });

    it('Transform: drops a match whose awaited imports all resolve to exports that never reject', () => {
      const ev = (imports) => JSON.stringify([{ kind: 'Call', callee: 'load', calleeName: 'load', position: 'statement', awaited: false, awaitedImports: imports }]);
      const m = (id, evidence) => ({ id, path: 'src/stores/s.js', language: 'javascript', ruleId: FLOATING, startLine: id, endLine: id, symbolId: null, qualifiedName: null, evidence, basis: 'name', anchor: `a${id}`, suppressedInline: 0 });
      const { findings, stats } = computeAntipatternFindings({
        matches: [
          m(1, ev([{ module: '../data/w', name: 'getScore' }])),
          m(2, ev([{ module: '../data/w.js', name: 'getScore' }, { module: '../data/w.js', name: 'loadRun' }])),
          m(3, ev([{ module: './missing.js', name: 'getScore' }])),
          m(4, ev(null)),
        ],
        rules: catalogue.byId,
        commitPaths: ['src/data/w.js', 'src/stores/s.js'],
        neverRejects: new Map([['src/data/w.js', new Set(['getScore'])]]),
      });
      expect(findings.map((f) => f.startLine)).toEqual([2, 3, 4]);
      expect(stats.neverRejects).toBe(1);
    });

    it('the rule declares the cross-file excuse', () => {
      expect(catalogue.byId.get(FLOATING).crossFileUnless).toEqual(['awaitedImportsNeverReject']);
    });
  });

  describe('vendored-pip-install: a pip install --target folder is not production code', () => {
    it('pipInstallDirs finds the folders holding a *.dist-info folder (never the repo root, never *.egg-info)', () => {
      const dirs = pipInstallDirs([
        'tasks/a/libs/flask-3.0.1.dist-info/METADATA',
        'tasks/a/libs/flask/app.py',
        'tasks/a/libs/flask_package/click-8.1.7.dist-info/RECORD',
        // `pip install -e .` leaves an egg-info next to the repo's own package: still production.
        'src/mypkg.egg-info/PKG-INFO',
        'src/app.py',
        'top-1.0.dist-info/RECORD',
      ]);
      expect([...dirs].sort()).toEqual(['tasks/a/libs', 'tasks/a/libs/flask_package']);
    });

    it('Transform: drops matches under such a folder, at any depth, and keeps the rest', () => {
      const m = (id, p) => ({ id, path: p, language: 'python', ruleId: FLOATING, startLine: 1, endLine: 1, symbolId: null, qualifiedName: null, evidence: '[]', basis: 'name', anchor: `a${id}`, suppressedInline: 0 });
      const { findings, stats } = computeAntipatternFindings({
        matches: [m(1, 'tasks/a/libs/flask/app.py'), m(2, 'tasks/a/libs/x/y/z.py'), m(3, 'tasks/a/app.py'), m(4, 'tasks/a/libsx/app.py')],
        rules: catalogue.byId,
        installDirs: new Set(['tasks/a/libs']),
      });
      expect(findings.map((f) => f.path)).toEqual(['tasks/a/app.py', 'tasks/a/libsx/app.py']);
      expect(stats.nonProduction).toBe(2);
    });
  });

  describe('scratch-worktree-copy: committed scratch copies of the repo are not production code', () => {
    it.each(['rebase-tmp/local-wt/frontend/composables/useProvider.ts', 'sandbox-test/newwt/frontend-practice/src/stores/calendar.ts', 'tmp/a.js', 'src/temp/b.py', 'scratch/c.rb'])(
      '%s is non-production',
      (p) => expect(isNonProductionPath(p)).toBe(true),
    );

    it.each(['src/templates/a.js', 'app/temperature/b.rb', 'src/attempts/c.ts', 'src/sandboxed.js'])('%s is still production', (p) => {
      expect(isNonProductionPath(p)).toBe(false);
    });
  });

  describe('vendored-tool-copy: hidden tool folders are not production code', () => {
    it.each(['.ombutocode/src/src/renderer/stores/agentToolsStore.js', '.jeffcode/src/src/renderer/App.vue', 'app/.storybook/main.js', 'oshili/rebase-tmp/x/.jeffcode/src/a.ts'])(
      '%s is non-production',
      (p) => expect(isNonProductionPath(p)).toBe(true),
    );

    it.each(['src/renderer/stores/repoStore.js', 'app/models/user.rb', 'client/src/hooks/a.ts', 'src/a.b/c.js'])('%s is still production', (p) => {
      expect(isNonProductionPath(p)).toBe(false);
    });
  });
});

describe('AC4: the round-1 report per rule × language is in the epic §13', () => {
  it('has a round-1 section with a row for every rule × language', () => {
    const text = fs.readFileSync(EPIC, 'utf8');
    const s13 = text.slice(text.indexOf('## 13. Implementation Notes'));
    const at = s13.indexOf('### Labelling round 1 (XLAP-018');
    expect(at).toBeGreaterThan(-1);
    const section = s13.slice(at).split(/\n### /)[0];
    const languages = [...catalogue.languages, 'vue'];
    for (const rule of catalogue.byId.keys()) {
      for (const language of languages) {
        expect(section, `${rule} × ${language}`).toMatch(new RegExp(`\\|\\s*\`${rule.replace('/', '\\/')}\`\\s*\\|\\s*${language}\\s*\\|`));
      }
    }
  });
});
