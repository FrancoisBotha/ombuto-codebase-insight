// Read-only Complexity screen and Files Metrics tab queries (FNCPX-004,
// FR-013, FR-016) over metric_function / metric_file joined back to raw_symbol,
// raw_function and raw_tree_entry for one commit. Metrics are seeded by the
// real Transform stage; a second commit sharing the database must not leak.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getComplexity,
  getFileMetrics,
  COMPLEXITY_BUCKETS,
  DEFAULT_THRESHOLDS,
} from '../../../../src/main/queries/complexityQueries.js';
import { makeTempDb, seedCommit, seedSymbol, seedMetrics, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const APP_JS = ['// header', 'export function a(x) {', '  if (x) return 1;', '  return 2;', '}', '', '/* block */', 'function b() {}', ''].join('\n');
const HANDLERS_JS = ['function handle() {}', '', '// c', 'function route() {}', 'function small() {}', ''].join('\n');
const UTIL_PY = ['# comment', 'class Util:', '    def run(self):', '        return 1', '', 'def helper():', '    pass', ''].join('\n');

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

/** Cyclomatic values seeded below: 2 1 25 12 3 8 16 1 (sorted 1 1 2 3 8 12 16 25). */
function seedFunctions(db) {
  const app = sha(COMMIT_A, 'src/app.js');
  const handlers = sha(COMMIT_A, 'src/api/handlers.js');
  const util = sha(COMMIT_A, 'lib/util.py');
  const test = sha(COMMIT_A, 'tests/app.test.js');

  seedSymbol(db, { blobSha: app, kind: 'function', name: 'a', isExported: true, startLine: 2, endLine: 5, fn: { params: 1, decisionPoints: 1, maxNesting: 1, cognitive: 1 } });
  seedSymbol(db, { blobSha: app, kind: 'function', name: 'b', startLine: 8, endLine: 8, fn: { params: 0, decisionPoints: 0, maxNesting: 0, cognitive: 0 } });
  seedSymbol(db, { blobSha: handlers, kind: 'function', name: 'handle', startLine: 1, endLine: 80, fn: { params: 5, decisionPoints: 24, maxNesting: 6, cognitive: 31 } });
  seedSymbol(db, { blobSha: handlers, kind: 'function', name: 'route', startLine: 4, endLine: 30, fn: { params: 2, decisionPoints: 11, maxNesting: 3, cognitive: 14 } });
  seedSymbol(db, { blobSha: handlers, kind: 'function', name: 'small', startLine: 5, endLine: 9, fn: { params: 1, decisionPoints: 2, maxNesting: 1, cognitive: 2 } });
  const cls = seedSymbol(db, { blobSha: util, kind: 'class', name: 'Util', startLine: 2, endLine: 4 });
  seedSymbol(db, { blobSha: util, kind: 'method', name: 'run', qualifiedName: 'Util.run', parentId: cls, startLine: 3, endLine: 4, fn: { params: 0, decisionPoints: 7, maxNesting: 2, cognitive: 9 } });
  seedSymbol(db, { blobSha: util, kind: 'function', name: 'helper', startLine: 6, endLine: 7, fn: { params: 0, decisionPoints: 15, maxNesting: 4, cognitive: 20 } });
  seedSymbol(db, { blobSha: test, kind: 'function', name: 't', startLine: 1, endLine: 1, fn: { params: 0, decisionPoints: 0, maxNesting: 0, cognitive: 0 } });
}

describe('complexityQueries', () => {
  let t;
  let db;

  beforeEach(async () => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
    seedFunctions(db);
    // Another commit with a monster function: must never show up for COMMIT_A.
    seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'other.js', content: 'x\n' }] });
    seedSymbol(db, { blobSha: sha(COMMIT_B, 'other.js'), kind: 'function', name: 'other', fn: { decisionPoints: 99, cognitive: 99 } });
    await seedMetrics(db, COMMIT_A);
    await seedMetrics(db, COMMIT_B);
  });
  afterEach(() => t.cleanup());

  describe('getComplexity', () => {
    it('stat strip: function and file counts, median and P90 CC, counts over warn and critical', () => {
      const c = getComplexity(db, COMMIT_A);
      expect(c.commitSha).toBe(COMMIT_A);
      expect(c.thresholds).toEqual({ warn: 10, critical: 20 });
      expect(c.stats).toEqual({
        functions: 8,
        files: 4, // files with at least one function
        medianCc: 3, // nearest-rank: ceil(0.5 * 8) = 4th → 3
        p90Cc: 25, // ceil(0.9 * 8) = 8th → 25
        overWarn: 3, // 25 12 16
        overCritical: 1, // 25
      });
    });

    it('applies a different threshold pair to the "over" counts, the long tail and severities', () => {
      const c = getComplexity(db, COMMIT_A, { warn: 15, critical: 30 });
      expect(c.thresholds).toEqual({ warn: 15, critical: 30 });
      expect(c.stats).toMatchObject({ functions: 8, overWarn: 2, overCritical: 0 });
      expect(c.longTail.threshold).toBe(15);
      expect(c.longTail.excessTotal).toBe(10 + 1); // 25 → 10 over, 16 → 1 over
      const sev = Object.fromEntries(c.topFunctions.map((f) => [f.name, f.severity]));
      expect(sev).toMatchObject({ handle: 'warning', helper: 'warning', route: 'info', run: 'info' });
    });

    it('falls back to the default thresholds for invalid or inverted pairs', () => {
      expect(getComplexity(db, COMMIT_A, { warn: 'x', critical: 20 }).thresholds).toEqual(DEFAULT_THRESHOLDS);
      expect(getComplexity(db, COMMIT_A, { warn: 20, critical: 10 }).thresholds).toEqual(DEFAULT_THRESHOLDS);
      expect(getComplexity(db, COMMIT_A, { warn: 0, critical: 10 }).thresholds).toEqual(DEFAULT_THRESHOLDS);
    });

    it('distribution histogram counts functions per cyclomatic bucket in bucket order', () => {
      const c = getComplexity(db, COMMIT_A);
      expect(c.histogram.map((b) => b.label)).toEqual(COMPLEXITY_BUCKETS.map((b) => b.label));
      expect(c.histogram.map((b) => b.functions)).toEqual([3, 1, 1, 1, 1, 1, 0]);
      expect(c.histogram[0]).toEqual({ label: '1–2', min: 1, max: 3, functions: 3 });
      expect(c.histogram.at(-1)).toEqual({ label: '31+', min: 31, max: null, functions: 0 });
      expect(c.histogram.reduce((n, b) => n + b.functions, 0)).toBe(8);
    });

    it('long tail: functions over the warn threshold, their excess share and the remainder', () => {
      const { longTail } = getComplexity(db, COMMIT_A, { tailLimit: 2 });
      expect(longTail.threshold).toBe(10);
      expect(longTail.functionsOver).toBe(3);
      expect(longTail.excessTotal).toBe(15 + 2 + 6);
      expect(longTail.top.map((f) => [f.name, f.path, f.cyclomatic, f.excess])).toEqual([
        ['handle', 'src/api/handlers.js', 25, 15],
        ['helper', 'lib/util.py', 16, 6],
      ]);
      expect(longTail.top[0].share).toBeCloseTo(15 / 23, 6);
      expect(longTail.topShare).toBeCloseTo(21 / 23, 6);
      expect(longTail.others).toEqual({ functions: 1, excess: 2 });
    });

    it('average CC by module, highest first, with function counts and over-critical counts', () => {
      const { modules } = getComplexity(db, COMMIT_A);
      expect(modules.map((m) => m.modulePath)).toEqual(['src/api', 'lib', 'src', 'tests']);
      expect(modules[0]).toMatchObject({ modulePath: 'src/api', functions: 3, maxCc: 25, overWarn: 2, overCritical: 1 });
      expect(modules[0].avgCc).toBeCloseTo(40 / 3, 6);
      expect(modules[1]).toMatchObject({ modulePath: 'lib', functions: 2, avgCc: 12, maxCc: 16, overWarn: 1, overCritical: 0 });
      expect(modules[2]).toMatchObject({ modulePath: 'src', functions: 2, avgCc: 1.5 });
      expect(modules[3]).toMatchObject({ modulePath: 'tests', functions: 1, avgCc: 1 });
    });

    it('most-complex list: name, path, cyclomatic, cognitive, nesting, params and lines, most complex first', () => {
      const { topFunctions } = getComplexity(db, COMMIT_A, { limit: 3 });
      expect(topFunctions).toEqual([
        {
          symbolId: expect.any(Number),
          name: 'handle',
          qualifiedName: 'handle',
          kind: 'function',
          path: 'src/api/handlers.js',
          startLine: 1,
          endLine: 80,
          lines: 80,
          cyclomatic: 25,
          cognitive: 31,
          maxNesting: 6,
          params: 5,
          band: 'very_high',
          severity: 'critical',
        },
        expect.objectContaining({ name: 'helper', path: 'lib/util.py', cyclomatic: 16, cognitive: 20, maxNesting: 4, params: 0, severity: 'warning' }),
        expect.objectContaining({ name: 'route', path: 'src/api/handlers.js', cyclomatic: 12, cognitive: 14, severity: 'warning' }),
      ]);
      const all = getComplexity(db, COMMIT_A).topFunctions;
      expect(all.map((f) => f.cyclomatic)).toEqual([25, 16, 12, 8, 3, 2, 1, 1]);
      expect(all[3]).toMatchObject({ name: 'run', qualifiedName: 'Util.run', kind: 'method', path: 'lib/util.py', cyclomatic: 8, severity: 'info' });
      expect(all.map((f) => f.name)).not.toContain('other');
    });

    it('is empty, not an error, for a commit with no metrics yet', () => {
      seedCommit(db, { commitSha: 'c'.repeat(40), files: [{ path: 'x.js', content: 'x\n' }] });
      const c = getComplexity(db, 'c'.repeat(40));
      expect(c.stats).toEqual({ functions: 0, files: 0, medianCc: 0, p90Cc: 0, overWarn: 0, overCritical: 0 });
      expect(c.histogram.every((b) => b.functions === 0)).toBe(true);
      expect(c.longTail).toMatchObject({ functionsOver: 0, excessTotal: 0, topShare: 0, top: [], others: { functions: 0, excess: 0 } });
      expect(c.modules).toEqual([]);
      expect(c.topFunctions).toEqual([]);
      expect(getComplexity(db, 'd'.repeat(40)).stats.functions).toBe(0); // unknown commit
    });

    // CXPERF-001: the single-pass rewrite must keep these rules.
    it('a blob tracked at two paths yields one function row, at the first path (min(t.path))', async () => {
      const C = 'c'.repeat(40);
      const dup = fakeBlobSha('dup-blob');
      const dupWide = fakeBlobSha('dup-blob-wide');
      seedCommit(db, {
        commitSha: C,
        files: [
          { path: 'b/dup.js', content: 'x\n', sha: dup },
          { path: 'a/dup.js', content: 'x\n', sha: dup },
          { path: '\u{1F600}/wide.js', content: 'y\n', sha: dupWide },
          { path: '～/wide.js', content: 'y\n', sha: dupWide },
        ],
      });
      seedSymbol(db, { blobSha: dup, kind: 'function', name: 'twice', startLine: 1, endLine: 1, fn: { decisionPoints: 4 } });
      seedSymbol(db, { blobSha: dupWide, kind: 'function', name: 'wide', startLine: 1, endLine: 1, fn: { decisionPoints: 2 } });
      await seedMetrics(db, C);

      const c = getComplexity(db, C);
      expect(c.stats).toMatchObject({ functions: 2, files: 2 });
      // UTF-8 byte order: U+FF5E (EF BD 9E) sorts before U+1F600 (F0 9F 98 80).
      expect(c.topFunctions.map((f) => [f.name, f.path])).toEqual([
        ['twice', 'a/dup.js'],
        ['wide', '～/wide.js'],
      ]);
      expect(c.modules.map((m) => [m.modulePath, m.functions])).toEqual([
        ['a', 1],
        ['～', 1],
      ]);
    });

    it('orders paths and module paths by UTF-8 bytes, not UTF-16 code units, on every tie-break', async () => {
      const D = 'd'.repeat(40);
      const paths = ['\u{1F600}/f.js', '～/f.js', 'z/f.js'];
      seedCommit(db, { commitSha: D, files: paths.map((p) => ({ path: p, content: 'x\n' })) });
      for (const p of paths) {
        seedSymbol(db, { blobSha: sha(D, p), kind: 'function', name: `f${p}`, startLine: 3, endLine: 9, fn: { decisionPoints: 11, cognitive: 4 } });
      }
      await seedMetrics(db, D);

      const c = getComplexity(db, D);
      const order = ['z/f.js', '～/f.js', '\u{1F600}/f.js'];
      expect(c.topFunctions.map((f) => f.path)).toEqual(order);
      expect(c.longTail.top.map((f) => f.path)).toEqual(order);
      expect(c.modules.map((m) => m.modulePath)).toEqual(['z', '～', '\u{1F600}']);
    });

    it('drops functions whose file has no metric_file row from the module averages only', () => {
      db.prepare('DELETE FROM metric_file WHERE commit_sha = ? AND path = ?').run(COMMIT_A, 'lib/util.py');
      const c = getComplexity(db, COMMIT_A);
      expect(c.stats).toEqual({ functions: 8, files: 4, medianCc: 3, p90Cc: 25, overWarn: 3, overCritical: 1 });
      expect(c.histogram.map((b) => b.functions)).toEqual([3, 1, 1, 1, 1, 1, 0]);
      expect(c.longTail.top.map((f) => f.name)).toEqual(['handle', 'helper', 'route']);
      expect(c.topFunctions.map((f) => f.name)).toContain('helper');
      expect(c.modules.map((m) => m.modulePath)).toEqual(['src/api', 'src', 'tests']);
    });

    it('keeps nothing between calls: a changed database is reflected on the next call', () => {
      expect(getComplexity(db, COMMIT_A).stats.functions).toBe(8);
      const { id } = db.prepare("SELECT id FROM raw_symbol WHERE name = 'helper'").get();
      db.prepare('DELETE FROM metric_function WHERE symbol_id = ?').run(id);
      const c = getComplexity(db, COMMIT_A);
      expect(c.stats.functions).toBe(7);
      expect(c.topFunctions.map((f) => f.name)).not.toContain('helper');
    });

    it('applies non-default limit, moduleLimit and tailLimit', () => {
      const c = getComplexity(db, COMMIT_A, { limit: 2, moduleLimit: 2, tailLimit: 1 });
      expect(c.topFunctions.map((f) => f.name)).toEqual(['handle', 'helper']);
      expect(c.modules.map((m) => m.modulePath)).toEqual(['src/api', 'lib']);
      expect(c.longTail.top.map((f) => f.name)).toEqual(['handle']);
      expect(c.longTail.others).toEqual({ functions: 2, excess: 8 });
    });
  });

  describe('getFileMetrics', () => {
    it('returns the file tiles and per-function rows in line order for a path', () => {
      const m = getFileMetrics(db, COMMIT_A, 'src/api/handlers.js');
      expect(m.commitSha).toBe(COMMIT_A);
      expect(m.path).toBe('src/api/handlers.js');
      expect(m.file).toEqual({
        language: 'javascript',
        modulePath: 'src/api',
        lines: 5,
        loc: 3,
        functionCount: 3,
        complexitySum: 40,
        complexityMax: 25,
        complexityAvg: 40 / 3,
        isTest: false,
      });
      expect(m.functions.map((f) => [f.name, f.startLine, f.endLine, f.lines, f.cyclomatic, f.cognitive, f.maxNesting, f.params])).toEqual([
        ['handle', 1, 80, 80, 25, 31, 6, 5],
        ['route', 4, 30, 27, 12, 14, 3, 2],
        ['small', 5, 9, 5, 3, 2, 1, 1],
      ]);
      expect(m.functions[0]).toMatchObject({ symbolId: expect.any(Number), qualifiedName: 'handle', kind: 'function', band: 'very_high', severity: 'critical' });
    });

    it('marks test files and includes methods with their qualified names', () => {
      expect(getFileMetrics(db, COMMIT_A, 'tests/app.test.js').file).toMatchObject({ isTest: true, functionCount: 1 });
      const py = getFileMetrics(db, COMMIT_A, 'lib/util.py');
      expect(py.functions.map((f) => f.qualifiedName)).toEqual(['Util.run', 'helper']);
      expect(py.functions[0].kind).toBe('method');
    });

    it('returns empty function rows and zero tiles for an analysed file with no functions', () => {
      const m = getFileMetrics(db, COMMIT_A, 'README.md');
      expect(m.file).toMatchObject({ loc: 2, functionCount: 0, complexitySum: 0, complexityMax: 0, complexityAvg: 0 });
      expect(m.functions).toEqual([]);
    });

    it('returns null tiles and no functions when the file has no metrics yet, and null for an untracked path', () => {
      seedCommit(db, { commitSha: 'c'.repeat(40), files: [{ path: 'x.js', content: 'x\n' }] });
      expect(getFileMetrics(db, 'c'.repeat(40), 'x.js')).toEqual({ commitSha: 'c'.repeat(40), path: 'x.js', file: null, functions: [] });
      expect(getFileMetrics(db, COMMIT_A, 'nope.js')).toBeNull();
      expect(getFileMetrics(db, COMMIT_A, 'other.js')).toBeNull(); // only tracked at COMMIT_B
      expect(getFileMetrics(db, COMMIT_A, 'assets/logo.png')).toEqual({ commitSha: COMMIT_A, path: 'assets/logo.png', file: null, functions: [] });
    });

    it('rejects a non-string path', () => {
      expect(() => getFileMetrics(db, COMMIT_A, 42)).toThrow(TypeError);
    });
  });

  it('never writes: every query works on a readonly connection', async () => {
    const { openInsightDb } = await import('../../../../src/shared/db/insightDb.js');
    const ro = openInsightDb(t.repoPath, { userDataPath: t.userDataPath, readonly: true });
    try {
      expect(ro.readonly).toBe(true);
      expect(getComplexity(ro, COMMIT_A).stats.functions).toBe(8);
      expect(getFileMetrics(ro, COMMIT_A, 'src/app.js').functions).toHaveLength(2);
    } finally {
      ro.close();
    }
  });
});
