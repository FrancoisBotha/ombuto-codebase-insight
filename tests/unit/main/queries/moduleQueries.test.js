// Read-only module structure queries (MODST-006, epic 6 §8): module graph,
// module detail, file dependencies and co-change partners. Seeded with fixture
// metric_module / metric_module_edge / metric_cycle / metric_import_edge /
// metric_cochange rows written straight into a temp insight.db.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getModuleGraph,
  getModuleDetail,
  getFileDependencies,
  getCochangePartners,
  emptyModuleGraph,
  emptyModuleDetail,
  emptyFileDependencies,
  emptyCochange,
  DEFAULT_COCHANGE_LIMIT,
} from '../../../../src/main/queries/moduleQueries.js';
import { formatImportStats } from '../../../../src/worker/transform/importEdges.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const FILES = [
  'src/a/one.js',
  'src/a/two.js',
  'src/b/three.js',
  'src/c/four.js',
  'main.js',
].map((path) => ({ path, lines: 5 }));

// Modules: src/a <-> src/b is a cycle (id 1); src/c and '.' are not in one.
const MODULES = [
  { path: '.', files: 1, loc: 5, fanIn: 0, fanOut: 1, instability: 1, bus: 1, cycle: null },
  { path: 'src/a', files: 2, loc: 10, fanIn: 2, fanOut: 1, instability: 1 / 3, bus: 2, cycle: 1 },
  { path: 'src/b', files: 1, loc: 5, fanIn: 1, fanOut: 2, instability: 2 / 3, bus: 1, cycle: 1 },
  { path: 'src/c', files: 1, loc: 5, fanIn: 1, fanOut: 0, instability: 0, bus: 0, cycle: null },
];
const MODULE_EDGES = [
  { from: '.', to: 'src/a', count: 1, inCycle: 0 },
  { from: 'src/a', to: 'src/b', count: 2, inCycle: 1 },
  { from: 'src/b', to: 'src/a', count: 1, inCycle: 1 },
  { from: 'src/b', to: 'src/c', count: 3, inCycle: 0 },
];
const FILE_EDGES = [
  { from: 'main.js', to: 'src/a/one.js', count: 1 },
  { from: 'src/a/one.js', to: 'src/b/three.js', count: 2 },
  { from: 'src/b/three.js', to: 'src/a/two.js', count: 1 },
  { from: 'src/b/three.js', to: 'src/c/four.js', count: 3 },
];
const COCHANGE = [
  // path_a < path_b
  { a: 'src/a/one.js', b: 'src/b/three.js', co: 4, support: 0.4, confidence: 0.8, edge: 1 },
  { a: 'src/a/one.js', b: 'src/c/four.js', co: 3, support: 0.3, confidence: 0.6, edge: 0 },
  { a: 'main.js', b: 'src/a/one.js', co: 2, support: 0.2, confidence: 0.9, edge: 1 },
  { a: 'src/a/one.js', b: 'src/a/two.js', co: 5, support: 0.5, confidence: 0.6, edge: 0 },
  { a: 'src/b/three.js', b: 'src/c/four.js', co: 2, support: 0.2, confidence: 0.5, edge: 1 },
];

function seedStructure(db, commitSha = COMMIT_A, { importNote = formatImportStats({ resolved: 9, unresolved: 1 }) } = {}) {
  seedCommit(db, { commitSha, files: FILES, stages: { transform: { status: 'done', error: importNote } } });
  const m = db.prepare(
    `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of MODULES) m.run(commitSha, r.path, r.files, r.loc, r.fanIn, r.fanOut, r.instability, r.bus, r.cycle);
  const me = db.prepare('INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle) VALUES (?, ?, ?, ?, ?)');
  for (const e of MODULE_EDGES) me.run(commitSha, e.from, e.to, e.count, e.inCycle);
  db.prepare('INSERT INTO metric_cycle (commit_sha, cycle_id, module_count, edge_count) VALUES (?, 1, 2, 2)').run(commitSha);
  const fe = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, ?)');
  for (const e of FILE_EDGES) fe.run(commitSha, e.from, e.to, e.count);
  const cc = db.prepare(
    `INSERT INTO metric_cochange (commit_sha, path_a, path_b, co_commits, support, confidence, has_import_edge)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const c of COCHANGE) cc.run(commitSha, c.a, c.b, c.co, c.support, c.confidence, c.edge);
}

/**
 * A test-only module edge src/c -> src/a (epic 48 FR-235) with `n` test files
 * behind it: src/c/t00.test.js imports src/a/two.js twice, the others import
 * src/a/one.js once, so the edge's import_count is n + 1.
 */
function seedTestOnlyEdge(db, n, commitSha = COMMIT_A) {
  db.prepare(
    'INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle, test_only) VALUES (?, ?, ?, ?, 0, 1)',
  ).run(commitSha, 'src/c', 'src/a', n + 1);
  const fe = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, ?)');
  for (let i = 0; i < n; i++) {
    const from = `src/c/t${String(i).padStart(2, '0')}.test.js`;
    fe.run(commitSha, from, i === 0 ? 'src/a/two.js' : 'src/a/one.js', i === 0 ? 2 : 1);
  }
}

describe('moduleQueries', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
  });
  afterEach(() => ctx.cleanup());

  describe('getModuleGraph', () => {
    it('returns modules, module edges with in_cycle, cycles and the unresolved-import share', () => {
      seedStructure(ctx.db);
      const g = getModuleGraph(ctx.db, COMMIT_A);
      expect(g.commitSha).toBe(COMMIT_A);
      expect(g.modules).toEqual([
        { path: '.', fileCount: 1, loc: 5, fanIn: 0, fanOut: 1, instability: 1, busFactor: 1, cycleId: null },
        { path: 'src/a', fileCount: 2, loc: 10, fanIn: 2, fanOut: 1, instability: 1 / 3, busFactor: 2, cycleId: 1 },
        { path: 'src/b', fileCount: 1, loc: 5, fanIn: 1, fanOut: 2, instability: 2 / 3, busFactor: 1, cycleId: 1 },
        { path: 'src/c', fileCount: 1, loc: 5, fanIn: 1, fanOut: 0, instability: 0, busFactor: 0, cycleId: null },
      ]);
      expect(g.edges).toEqual([
        { from: '.', to: 'src/a', importCount: 1, inCycle: false, testOnly: false },
        { from: 'src/a', to: 'src/b', importCount: 2, inCycle: true, testOnly: false },
        { from: 'src/b', to: 'src/a', importCount: 1, inCycle: true, testOnly: false },
        { from: 'src/b', to: 'src/c', importCount: 3, inCycle: false, testOnly: false },
      ]);
      expect(g.cycles).toEqual([{ cycleId: 1, moduleCount: 2, edgeCount: 2 }]);
      expect(g.unresolvedImports).toEqual({ resolved: 9, unresolved: 1, total: 10, share: 0.1 });
    });

    it('hides test-only edges by default and returns them flagged with includeTestOnly (epic 48 FR-237)', () => {
      seedStructure(ctx.db);
      seedTestOnlyEdge(ctx.db, 2);
      const byDefault = getModuleGraph(ctx.db, COMMIT_A);
      expect(byDefault.edges.map((e) => [e.from, e.to])).not.toContainEqual(['src/c', 'src/a']);
      expect(byDefault.edges.every((e) => e.testOnly === false)).toBe(true);
      expect(getModuleGraph(ctx.db, COMMIT_A, { includeTestOnly: false }).edges).toEqual(byDefault.edges);

      const all = getModuleGraph(ctx.db, COMMIT_A, { includeTestOnly: true });
      expect(all.edges).toHaveLength(byDefault.edges.length + 1);
      expect(all.edges.every((e) => typeof e.testOnly === 'boolean')).toBe(true);
      expect(all.edges).toContainEqual({ from: 'src/c', to: 'src/a', importCount: 3, inCycle: false, testOnly: true });
      // Edges stay ordered by from, to.
      expect(all.edges.map((e) => `${e.from}>${e.to}`)).toEqual(all.edges.map((e) => `${e.from}>${e.to}`).sort());
    });

    it('reports a zero unresolved share when the done transform stage left no import note', () => {
      seedStructure(ctx.db, COMMIT_A, { importNote: null });
      expect(getModuleGraph(ctx.db, COMMIT_A).unresolvedImports).toEqual({ resolved: null, unresolved: 0, total: null, share: 0 });
    });

    it('returns empty lists and a null share, never an error, for a repo without data', () => {
      expect(getModuleGraph(ctx.db, COMMIT_A)).toEqual(emptyModuleGraph(COMMIT_A));
      expect(emptyModuleGraph(COMMIT_A)).toEqual({ commitSha: COMMIT_A, modules: [], edges: [], cycles: [], unresolvedImports: null });
      seedCommit(ctx.db, { commitSha: COMMIT_B, files: FILES }); // analysed, transform skipped
      expect(getModuleGraph(ctx.db, COMMIT_B)).toEqual(emptyModuleGraph(COMMIT_B));
    });

    it('is scoped to the requested commit', () => {
      seedStructure(ctx.db, COMMIT_A);
      seedCommit(ctx.db, { commitSha: COMMIT_B, files: FILES });
      expect(getModuleGraph(ctx.db, COMMIT_B).modules).toEqual([]);
    });
  });

  describe('getModuleDetail', () => {
    it("returns a module's stats plus the modules it imports and is imported by", () => {
      seedStructure(ctx.db);
      const d = getModuleDetail(ctx.db, COMMIT_A, 'src/b');
      expect(d.commitSha).toBe(COMMIT_A);
      expect(d.path).toBe('src/b');
      expect(d.module).toEqual({ path: 'src/b', fileCount: 1, loc: 5, fanIn: 1, fanOut: 2, instability: 2 / 3, busFactor: 1, cycleId: 1 });
      expect(d.imports).toEqual([
        { path: 'src/c', importCount: 3, inCycle: false, cycleId: null, testOnly: false, importPairs: [] },
        { path: 'src/a', importCount: 1, inCycle: true, cycleId: 1, testOnly: false, importPairs: [] },
      ]);
      expect(d.importedBy).toEqual([{ path: 'src/a', importCount: 2, inCycle: true, cycleId: 1, testOnly: false, importPairs: [] }]);
    });

    it('lists up to 10 (from file, to file) import pairs behind a test-only edge (epic 48 FR-237)', () => {
      seedStructure(ctx.db);
      seedTestOnlyEdge(ctx.db, 12);
      const c = getModuleDetail(ctx.db, COMMIT_A, 'src/c');
      const toA = c.imports.find((n) => n.path === 'src/a');
      expect(toA).toMatchObject({ path: 'src/a', importCount: 13, inCycle: false, testOnly: true });
      expect(toA.importPairs).toHaveLength(10);
      // Most imports first, then by from and to path.
      expect(toA.importPairs[0]).toEqual({ from: 'src/c/t00.test.js', to: 'src/a/two.js', importCount: 2 });
      expect(toA.importPairs.slice(1, 3)).toEqual([
        { from: 'src/c/t01.test.js', to: 'src/a/one.js', importCount: 1 },
        { from: 'src/c/t02.test.js', to: 'src/a/one.js', importCount: 1 },
      ]);
      for (const p of toA.importPairs) {
        expect(p.from.startsWith('src/c/')).toBe(true);
        expect(p.to.startsWith('src/a/')).toBe(true);
      }
      // The other end sees the same edge and pairs.
      const a = getModuleDetail(ctx.db, COMMIT_A, 'src/a');
      const fromC = a.importedBy.find((n) => n.path === 'src/c');
      expect(fromC.testOnly).toBe(true);
      expect(fromC.importPairs).toEqual(toA.importPairs);
      // Production edges carry no pairs.
      expect(a.imports.every((n) => n.testOnly === false && n.importPairs.length === 0)).toBe(true);
    });

    it('returns a null module and empty lists for an unknown module or a repo without data', () => {
      expect(getModuleDetail(ctx.db, COMMIT_A, 'src/a')).toEqual(emptyModuleDetail(COMMIT_A, 'src/a'));
      seedStructure(ctx.db);
      expect(getModuleDetail(ctx.db, COMMIT_A, 'nope')).toEqual({ commitSha: COMMIT_A, path: 'nope', module: null, imports: [], importedBy: [] });
    });

    it('rejects a non-string module path', () => {
      expect(() => getModuleDetail(ctx.db, COMMIT_A, 42)).toThrow(TypeError);
    });
  });

  describe('getFileDependencies', () => {
    it("returns a file's imports and importers with import_count and the other file's module cycle flag", () => {
      seedStructure(ctx.db);
      const f = getFileDependencies(ctx.db, COMMIT_A, 'src/b/three.js');
      expect(f).toEqual({
        commitSha: COMMIT_A,
        path: 'src/b/three.js',
        modulePath: 'src/b',
        inCycle: true,
        cycleId: 1,
        imports: [
          { path: 'src/c/four.js', modulePath: 'src/c', importCount: 3, inCycle: false },
          { path: 'src/a/two.js', modulePath: 'src/a', importCount: 1, inCycle: true },
        ],
        importers: [{ path: 'src/a/one.js', modulePath: 'src/a', importCount: 2, inCycle: true }],
      });
    });

    it("reports the file's own module as not in a cycle when it is not", () => {
      seedStructure(ctx.db);
      const f = getFileDependencies(ctx.db, COMMIT_A, 'main.js');
      expect(f.modulePath).toBe('.');
      expect(f.inCycle).toBe(false);
      expect(f.cycleId).toBeNull();
      expect(f.imports).toEqual([{ path: 'src/a/one.js', modulePath: 'src/a', importCount: 1, inCycle: true }]);
      expect(f.importers).toEqual([]);
    });

    it('returns empty lists, not an error, for a repo without data', () => {
      expect(getFileDependencies(ctx.db, COMMIT_A, 'src/a/one.js')).toEqual(emptyFileDependencies(COMMIT_A, 'src/a/one.js'));
      expect(emptyFileDependencies(COMMIT_A, 'src/a/one.js')).toEqual({
        commitSha: COMMIT_A,
        path: 'src/a/one.js',
        modulePath: null,
        inCycle: false,
        cycleId: null,
        imports: [],
        importers: [],
      });
    });

    it('rejects a non-string path', () => {
      expect(() => getFileDependencies(ctx.db, COMMIT_A, null)).toThrow(TypeError);
    });
  });

  describe('getCochangePartners', () => {
    it('returns the top N partners with co_commits, confidence and has_import_edge, strongest coupling first', () => {
      seedStructure(ctx.db);
      const c = getCochangePartners(ctx.db, COMMIT_A, 'src/a/one.js');
      expect(c.commitSha).toBe(COMMIT_A);
      expect(c.path).toBe('src/a/one.js');
      expect(c.partners).toEqual([
        { path: 'main.js', coCommits: 2, support: 0.2, confidence: 0.9, hasImportEdge: true },
        { path: 'src/b/three.js', coCommits: 4, support: 0.4, confidence: 0.8, hasImportEdge: true },
        { path: 'src/a/two.js', coCommits: 5, support: 0.5, confidence: 0.6, hasImportEdge: false },
        { path: 'src/c/four.js', coCommits: 3, support: 0.3, confidence: 0.6, hasImportEdge: false },
      ]);
    });

    it('limits to N partners', () => {
      seedStructure(ctx.db);
      const c = getCochangePartners(ctx.db, COMMIT_A, 'src/a/one.js', { limit: 2 });
      expect(c.partners.map((p) => p.path)).toEqual(['main.js', 'src/b/three.js']);
      expect(DEFAULT_COCHANGE_LIMIT).toBeGreaterThan(0);
      // A bad limit falls back to the default rather than failing.
      expect(getCochangePartners(ctx.db, COMMIT_A, 'src/a/one.js', { limit: -3 }).partners).toHaveLength(4);
    });

    it('returns empty partners, not an error, for a repo without data', () => {
      expect(getCochangePartners(ctx.db, COMMIT_A, 'src/a/one.js')).toEqual(emptyCochange(COMMIT_A, 'src/a/one.js'));
      expect(emptyCochange(COMMIT_A, 'x.js')).toEqual({ commitSha: COMMIT_A, path: 'x.js', partners: [] });
    });

    it('rejects a non-string path', () => {
      expect(() => getCochangePartners(ctx.db, COMMIT_A, undefined)).toThrow(TypeError);
    });
  });
});
