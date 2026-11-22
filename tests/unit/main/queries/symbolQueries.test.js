// Read-only Size & Inventory parser-derived aggregates (FNCPX-004, FR-015):
// comment/blank line splits from metric_file.loc and the file content, symbol
// counts and per-language unit counts from raw_symbol kinds, and the largest
// functions from raw_function. Scoped to one commit; empty before metrics exist.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getInventorySymbols, SYMBOL_GROUPS } from '../../../../src/main/queries/symbolQueries.js';
import { makeTempDb, seedCommit, seedSymbol, seedMetrics, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const APP_JS = ['// header', 'export function a(x) {', '  if (x) return 1;', '  return 2;', '}', '', '/* block */', 'function b() {}', ''].join('\n');
const HANDLERS_JS = ['function handle() {}', '', '// c', 'function route() {}', 'function small() {}', ''].join('\n');
const UTIL_PY = ['# comment', 'class Util:', '    def run(self):', '        return 1', '', 'def helper():', '    pass', ''].join('\n');

// Per file: total / code / comment / blank
//   README.md             3 / 2 / 0 / 1
//   src/app.js            8 / 5 / 2 / 1
//   src/api/handlers.js   5 / 3 / 1 / 1
//   lib/util.py           7 / 5 / 1 / 1
//   tests/app.test.js     1 / 1 / 0 / 0
//   dist/bundle.min.js    1 / 1 / 0 / 0   (generated, still a text file)
//   assets/logo.png       binary, excluded
const FILES = [
  { path: 'README.md', content: '# Title\n\ntext\n' },
  { path: 'src/app.js', content: APP_JS },
  { path: 'src/api/handlers.js', content: HANDLERS_JS },
  { path: 'lib/util.py', content: UTIL_PY },
  { path: 'tests/app.test.js', content: 'test("x", () => {});\n' },
  { path: 'assets/logo.png', binary: true, bytes: 100 },
  { path: 'dist/bundle.min.js', content: 'x\n', generated: true },
];

const sha = (commit, p) => fakeBlobSha(`${commit}:${p}`);

function seedSymbols(db) {
  const app = sha(COMMIT_A, 'src/app.js');
  const handlers = sha(COMMIT_A, 'src/api/handlers.js');
  const util = sha(COMMIT_A, 'lib/util.py');
  const test = sha(COMMIT_A, 'tests/app.test.js');

  seedSymbol(db, { blobSha: app, kind: 'function', name: 'a', isExported: true, startLine: 2, endLine: 5, fn: { params: 1, decisionPoints: 1, cognitive: 1 } });
  seedSymbol(db, { blobSha: app, kind: 'function', name: 'b', startLine: 8, endLine: 8, fn: {} });
  seedSymbol(db, { blobSha: app, kind: 'class', name: 'App', isExported: true, startLine: 1, endLine: 1 });
  seedSymbol(db, { blobSha: app, kind: 'interface', name: 'Opts' });
  seedSymbol(db, { blobSha: app, kind: 'enum', name: 'Mode' });
  seedSymbol(db, { blobSha: app, kind: 'type', name: 'Id' });
  seedSymbol(db, { blobSha: app, kind: 'module', name: 'M' });
  seedSymbol(db, { blobSha: app, kind: 'variable', name: 'v' });
  seedSymbol(db, { blobSha: handlers, kind: 'function', name: 'handle', startLine: 1, endLine: 80, fn: { params: 5, decisionPoints: 24, cognitive: 31 } });
  seedSymbol(db, { blobSha: handlers, kind: 'function', name: 'route', startLine: 4, endLine: 30, fn: { params: 2, decisionPoints: 11, cognitive: 14 } });
  seedSymbol(db, { blobSha: handlers, kind: 'function', name: 'small', startLine: 5, endLine: 9, fn: { params: 1, decisionPoints: 2, cognitive: 2 } });
  const cls = seedSymbol(db, { blobSha: util, kind: 'class', name: 'Util', startLine: 2, endLine: 4 });
  seedSymbol(db, { blobSha: util, kind: 'method', name: 'run', qualifiedName: 'Util.run', parentId: cls, startLine: 3, endLine: 4, fn: { decisionPoints: 7, cognitive: 9 } });
  seedSymbol(db, { blobSha: util, kind: 'function', name: 'helper', startLine: 6, endLine: 7, fn: { decisionPoints: 15, cognitive: 20 } });
  seedSymbol(db, { blobSha: test, kind: 'function', name: 't', startLine: 1, endLine: 1, fn: {} });
}

describe('symbolQueries.getInventorySymbols', () => {
  let t;
  let db;

  beforeEach(async () => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
    seedSymbols(db);
    seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'other.js', content: 'x\n' }] });
    seedSymbol(db, { blobSha: sha(COMMIT_B, 'other.js'), kind: 'function', name: 'other', startLine: 1, endLine: 500, fn: { decisionPoints: 99 } });
    await seedMetrics(db, COMMIT_A);
    await seedMetrics(db, COMMIT_B);
  });
  afterEach(() => t.cleanup());

  it('splits the text lines of the commit into code, comment and blank, in total and per language', () => {
    const inv = getInventorySymbols(db, COMMIT_A);
    expect(inv.commitSha).toBe(COMMIT_A);
    expect(inv.lines).toEqual({ total: 25, code: 17, comment: 4, blank: 4 });
    const byLang = Object.fromEntries(inv.linesByLanguage.map((l) => [l.language, l]));
    expect(byLang.javascript).toEqual({ language: 'javascript', files: 4, total: 15, code: 10, comment: 3, blank: 2 });
    expect(byLang.python).toEqual({ language: 'python', files: 1, total: 7, code: 5, comment: 1, blank: 1 });
    expect(byLang.markdown).toEqual({ language: 'markdown', files: 1, total: 3, code: 2, comment: 0, blank: 1 });
    expect(inv.linesByLanguage.map((l) => l.total)).toEqual([15, 7, 3]); // most lines first
  });

  it('counts functions, classes, methods and types from raw_symbol kinds, plus the raw kind map', () => {
    const inv = getInventorySymbols(db, COMMIT_A);
    expect(inv.symbols).toEqual({
      functions: 7, // a b handle route small helper t
      classes: 2, // App Util
      methods: 1, // Util.run
      types: 3, // Opts Mode Id
      kinds: { function: 7, class: 2, method: 1, interface: 1, enum: 1, type: 1, module: 1, variable: 1 },
    });
    expect(SYMBOL_GROUPS.types).toEqual(['interface', 'type', 'enum']);
  });

  it('lists the largest functions by line count with their path, lines and cyclomatic', () => {
    const inv = getInventorySymbols(db, COMMIT_A, { largestLimit: 3 });
    expect(inv.largestFunctions).toEqual([
      { symbolId: expect.any(Number), name: 'handle', qualifiedName: 'handle', kind: 'function', path: 'src/api/handlers.js', startLine: 1, endLine: 80, lines: 80, cyclomatic: 25 },
      expect.objectContaining({ name: 'route', lines: 27, cyclomatic: 12 }),
      expect.objectContaining({ name: 'small', lines: 5, cyclomatic: 3 }),
    ]);
    const all = getInventorySymbols(db, COMMIT_A).largestFunctions;
    expect(all).toHaveLength(8);
    expect(all.map((f) => f.name)).not.toContain('other');
  });

  it('gives per-language unit counts derived from symbol kinds and export flags', () => {
    const { languageUnits } = getInventorySymbols(db, COMMIT_A);
    expect(languageUnits.map((u) => u.language)).toEqual(['javascript', 'python']);
    expect(languageUnits[0]).toEqual({
      language: 'javascript',
      symbols: 12,
      exports: 2,
      kinds: { function: 6, class: 1, interface: 1, enum: 1, type: 1, module: 1, variable: 1 },
    });
    expect(languageUnits[1]).toEqual({ language: 'python', symbols: 3, exports: 0, kinds: { class: 1, method: 1, function: 1 } });
  });

  it('is empty, not an error, before metrics exist and for an unknown commit', () => {
    const c = 'c'.repeat(40);
    seedCommit(db, { commitSha: c, files: [{ path: 'x.js', content: 'x\n\n' }] });
    const inv = getInventorySymbols(db, c);
    expect(inv.lines).toEqual({ total: 2, code: null, comment: null, blank: null });
    expect(inv.linesByLanguage).toEqual([]);
    expect(inv.symbols).toEqual({ functions: 0, classes: 0, methods: 0, types: 0, kinds: {} });
    expect(inv.largestFunctions).toEqual([]);
    expect(inv.languageUnits).toEqual([]);
    expect(getInventorySymbols(db, 'd'.repeat(40)).lines).toEqual({ total: 0, code: null, comment: null, blank: null });
  });

  it('counts a Ruby class or module reopened in several files once (RUBY-002, epic 30 §10)', () => {
    const c = 'e'.repeat(40);
    const files = [
      { path: 'lib/billing/invoice.rb', content: 'module Billing\n  class Invoice\n    def sum; end\n  end\nend\n' },
      { path: 'lib/billing/invoice_ext.rb', content: 'module Billing\n  class Invoice\n    def ext; end\n  end\nend\n' },
      { path: 'lib/other.rb', content: 'class Other; end\n' },
      { path: 'src/a.js', content: 'class Same {}\n' },
      { path: 'src/b.js', content: 'class Same {}\n' },
    ];
    // seedInsightDb's extension guess has no .rb, so name the language.
    seedCommit(db, { commitSha: c, files: files.map((f) => (f.path.endsWith('.rb') ? { ...f, language: 'ruby' } : f)) });
    const blob = (p) => fakeBlobSha(`${c}:${p}`);
    for (const p of ['lib/billing/invoice.rb', 'lib/billing/invoice_ext.rb']) {
      const mod = seedSymbol(db, { blobSha: blob(p), kind: 'module', name: 'Billing', isExported: true });
      const cls = seedSymbol(db, { blobSha: blob(p), kind: 'class', name: 'Invoice', qualifiedName: 'Billing::Invoice', parentId: mod });
      const m = p.endsWith('_ext.rb') ? 'ext' : 'sum';
      seedSymbol(db, { blobSha: blob(p), kind: 'method', name: m, qualifiedName: `Billing::Invoice#${m}`, parentId: cls, isExported: true, fn: {} });
    }
    seedSymbol(db, { blobSha: blob('lib/other.rb'), kind: 'class', name: 'Other', isExported: true });
    // Other languages keep counting rows: same-named classes in two JS files are two classes.
    seedSymbol(db, { blobSha: blob('src/a.js'), kind: 'class', name: 'Same' });
    seedSymbol(db, { blobSha: blob('src/b.js'), kind: 'class', name: 'Same' });

    const inv = getInventorySymbols(db, c);
    expect(inv.symbols).toMatchObject({ classes: 4, methods: 2, kinds: { class: 4, module: 1, method: 2 } }); // Invoice, Other, Same ×2
    const ruby = inv.languageUnits.find((u) => u.language === 'ruby');
    expect(ruby).toEqual({ language: 'ruby', symbols: 5, exports: 4, kinds: { module: 1, class: 2, method: 2 } });
    expect(inv.languageUnits.find((u) => u.language === 'javascript')).toMatchObject({ symbols: 2, kinds: { class: 2 } });
  });

  it('never writes: works on a readonly connection', async () => {
    const { openInsightDb } = await import('../../../../src/shared/db/insightDb.js');
    const ro = openInsightDb(t.repoPath, { userDataPath: t.userDataPath, readonly: true });
    try {
      expect(ro.readonly).toBe(true);
      expect(getInventorySymbols(ro, COMMIT_A).symbols.functions).toBe(7);
    } finally {
      ro.close();
    }
  });
});
