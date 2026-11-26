// Read-only Code Quality queries (CQUAL-007, epic 7 FR-047): the stat strip
// behind the tab count pills and the Duplication, Dead Code, Type Safety, Docs
// & TODOs and Tests tabs. Run against a fixture insight.db: files and symbols
// seeded like Extract files, metric_file from the real Transform stage, and
// the quality metric rows (clusters, dead code, smells) written straight in so
// each test reasons about exact values. Every finding carries a path and a
// line range (startLine / endLine) so the UI can open Files at those lines.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getQualityStats,
  getDuplication,
  getDeadCode,
  getSmells,
  getDocsTodos,
  getUntestedFiles,
} from '../../../../src/main/queries/qualityQueries.js';
import { invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { makeTempDb, seedCommit, seedSymbol, seedMetrics, seedHistory, seedBlame, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const DAY = 86_400;
const HEAD_AT = 1_700_000_000;
const NOW = HEAD_AT + 10 * DAY;

// Two identical blocks (cluster 1, exact) and a renamed copy (cluster 2, structural).
const BLOCK = ['function total(items) {', '  let sum = 0;', '  for (const item of items) {', '    sum += item.price;', '  }', '  return sum;', '}'];
const RENAMED = ['function total(rows) {', '  let acc = 0;', '  for (const row of rows) {', '    acc += row.price;', '  }', '  return acc;', '}'];

const lines = (arr) => `${arr.join('\n')}\n`;

const FILES = [
  { path: 'src/orders.js', content: lines([...BLOCK, '// TODO: paginate this', 'export function a() {}', 'export function b() {}']) }, // 10 lines
  { path: 'src/refunds.js', content: lines(['// header', ...BLOCK, '// FIXME race on refund']) }, // 9 lines
  { path: 'src/tax.js', content: lines([...RENAMED, 'export const RATE = 1;']) }, // 8 lines
  { path: 'src/legacy.js', content: lines(['const x = 1;', 'const y = 2;', 'const z = 3;']) }, // 3 lines
  { path: 'src/orders.test.js', content: lines(["import { a } from './orders.js';", "test('a', () => a());"]) },
  { path: 'README.md', content: '# Readme\n' },
  { path: 'dist/bundle.min.js', content: lines(['// TODO generated', 'var a=1;']), generated: true },
];

const blob = (p, commit = COMMIT_A) => fakeBlobSha(`${commit}:${p}`);

async function seedQuality(db, { history = true } = {}) {
  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: HEAD_AT,
    files: FILES,
    stages: { extract_history: { status: history ? 'done' : 'skipped' }, transform: { status: 'done' } },
  });

  // Symbols: orders.js a (documented) and b (not), tax.js RATE (not), refunds.js private helper.
  seedSymbol(db, { blobSha: blob('src/orders.js'), kind: 'function', name: 'total', startLine: 1, endLine: 7, fn: {} });
  seedSymbol(db, { blobSha: blob('src/orders.js'), kind: 'function', name: 'a', isExported: true, hasDoc: true, startLine: 9, endLine: 9, fn: {} });
  const bId = seedSymbol(db, { blobSha: blob('src/orders.js'), kind: 'function', name: 'b', isExported: true, startLine: 10, endLine: 10, fn: {} });
  const rateId = seedSymbol(db, { blobSha: blob('src/tax.js'), kind: 'variable', name: 'RATE', isExported: true, startLine: 8, endLine: 8 });
  const helperId = seedSymbol(db, { blobSha: blob('src/refunds.js'), kind: 'function', name: 'total', startLine: 2, endLine: 8, fn: {} });

  // TODOs (the generated one must never show).
  const todo = db.prepare('INSERT INTO raw_todo (blob_sha, line, tag, text) VALUES (?, ?, ?, ?)');
  todo.run(blob('src/orders.js'), 8, 'TODO', 'paginate this');
  todo.run(blob('src/refunds.js'), 9, 'FIXME', 'race on refund');
  todo.run(blob('dist/bundle.min.js'), 1, 'TODO', 'generated');

  if (history) {
    const OLD = 'c'.repeat(40);
    seedHistory(db, [
      { sha: OLD, author: 'Ada', committedAt: NOW - 800 * DAY, subject: 'old', files: [{ path: 'src/orders.js' }] },
      { sha: COMMIT_A, parents: [OLD], author: 'Bob', committedAt: HEAD_AT, subject: 'new', files: [{ path: 'src/refunds.js' }] },
    ]);
    seedBlame(db, COMMIT_A, 'src/orders.js', [{ start: 1, count: 10, sha: OLD }]);
    seedBlame(db, COMMIT_A, 'src/refunds.js', [{ start: 1, count: 9, sha: COMMIT_A }]);
  }

  // Parsed by Extract files (seedCommit leaves 'skipped'), so Transform fills the quality columns.
  db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE is_generated = 0").run();
  await seedMetrics(db, COMMIT_A, { runId });

  // Quality findings, written straight in (Transform's own detectors are tested elsewhere).
  for (const t of ['metric_duplication_cluster', 'metric_duplication_instance', 'metric_dead_code', 'metric_smell']) {
    db.prepare(`DELETE FROM ${t} WHERE commit_sha = ?`).run(COMMIT_A);
  }
  // Verified groups as the DUPACC-004 worker stores them (current version, token spans, anchor/member evidence).
  const cluster = db.prepare(`INSERT INTO metric_duplication_cluster (commit_sha, cluster_id, algorithm_version, shared_tokens, line_count, instance_count)
    VALUES (?, ?, '${DUPLICATION_VERSION}', ?, ?, ?)`);
  const inst = db.prepare(`INSERT INTO metric_duplication_instance
    (commit_sha, cluster_id, path, start_line, end_line, start_token, end_token, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, 0, ?, 0, 1)`);
  const evidence = db.prepare(`INSERT INTO metric_duplication_evidence
    (commit_sha, cluster_id, evidence_id, algorithm_version, anchor_path, member_path, anchor_blob, member_blob, anchor_start, member_start, shared_tokens, match_kind)
    VALUES (?, ?, 1, '${DUPLICATION_VERSION}', ?, ?, ?, ?, 0, 0, ?, ?)`);
  cluster.run(COMMIT_A, 1, 60, 7, 2);
  inst.run(COMMIT_A, 1, 'src/orders.js', 1, 7, 60);
  inst.run(COMMIT_A, 1, 'src/refunds.js', 2, 8, 60);
  evidence.run(COMMIT_A, 1, 'src/orders.js', 'src/refunds.js', blob('src/orders.js'), blob('src/refunds.js'), 60, 'exact');
  cluster.run(COMMIT_A, 2, 55, 7, 2);
  inst.run(COMMIT_A, 2, 'src/orders.js', 1, 7, 55);
  inst.run(COMMIT_A, 2, 'src/tax.js', 1, 7, 55);
  evidence.run(COMMIT_A, 2, 'src/orders.js', 'src/tax.js', blob('src/orders.js'), blob('src/tax.js'), 55, 'structural');

  const dead = db.prepare('INSERT INTO metric_dead_code (commit_sha, path, symbol_id, reason, possible_dynamic_use) VALUES (?, ?, ?, ?, ?)');
  dead.run(COMMIT_A, 'src/orders.js', bId, 'unreferenced_export', 1);
  dead.run(COMMIT_A, 'src/tax.js', rateId, 'unreferenced_export', 0);
  dead.run(COMMIT_A, 'src/legacy.js', null, 'unimported_file', 0);
  dead.run(COMMIT_A, 'src/refunds.js', helperId, 'unused_private', 0);

  const smell = db.prepare('INSERT INTO metric_smell (commit_sha, path, line, language, rule_id, severity, message) VALUES (?, ?, ?, ?, ?, ?, ?)');
  smell.run(COMMIT_A, 'src/orders.js', 3, 'javascript', 'ts/eslint-disable', 'info', 'eslint-disable comment');
  smell.run(COMMIT_A, 'src/tax.js', 2, 'typescript', 'ts/any', 'warning', 'Explicit any');
  smell.run(COMMIT_A, 'src/tax.js', 5, 'typescript', 'ts/any', 'warning', 'Explicit any');
  smell.run(COMMIT_A, 'src/app.py', 4, 'python', 'py/bare-except', 'warning', 'Bare except:');

  // Churn for the Tests tab sort (Transform leaves it to history; set exact values).
  const churn = db.prepare('UPDATE metric_file SET churn_commits = ?, churn_lines = ? WHERE commit_sha = ? AND path = ?');
  churn.run(2, 40, COMMIT_A, 'src/refunds.js');
  churn.run(9, 10, COMMIT_A, 'src/tax.js');
  churn.run(null, null, COMMIT_A, 'src/legacy.js');
}

describe('qualityQueries', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
  });
  afterEach(() => t.cleanup());

  describe('fixture sanity', () => {
    it('maps orders.js to its test and leaves the other sources untested', async () => {
      await seedQuality(db);
      const rows = db.prepare('SELECT path, is_test, has_test FROM metric_file WHERE commit_sha = ? ORDER BY path').all(COMMIT_A);
      const by = Object.fromEntries(rows.map((r) => [r.path, r]));
      expect(by['src/orders.js'].has_test).toBe(1);
      expect(by['src/orders.test.js'].is_test).toBe(1);
      for (const p of ['src/refunds.js', 'src/tax.js', 'src/legacy.js']) expect(by[p].has_test, p).toBe(0);
    });
  });

  describe('getQualityStats (stat strip / tab count pills)', () => {
    it('counts duplication, dead code, smells, doc/TODO gaps and untested files', async () => {
      await seedQuality(db);
      const s = getQualityStats(db, COMMIT_A);
      expect(s.commitSha).toBe(COMMIT_A);
      expect(s.available).toBe(true);
      // Duplicated lines: orders 1-7, refunds 2-8, tax 1-7 (orders counted once).
      expect(s.duplication).toMatchObject({ clusters: 2, instances: 4, duplicatedLines: 21 });
      expect(s.duplication.totalLines).toBe(10 + 9 + 8 + 3 + 2);
      expect(s.duplication.share).toBeCloseTo(21 / 32);
      // DEADC-012: count and the by-reason split are confident findings only (orders.js b is possible dynamic use).
      expect(s.deadCode).toEqual({
        count: 3, unreferencedExports: 1, unimportedFiles: 1, unusedPrivates: 1, possibleDynamicUse: 1, testOnlyUse: 0, total: 4,
      });
      expect(s.smells).toMatchObject({ count: 4, bySeverity: { info: 1, warning: 3, error: 0 } });
      // DUPACC-008: the Docs & TODOs count is TODO-style comments only.
      expect(s.docsTodos).toEqual({ count: 2, todos: 2 });
      expect(s.tests).toMatchObject({ count: 3, untestedFiles: 3, sourceFiles: 4, testFiles: 1, testedFiles: 1 });
      expect(s.tests.testToSourceRatio).toBeCloseTo(1 / 4);
      expect(s.counts).toEqual({ duplication: 2, deadCode: 3, smells: 4, docsTodos: 2, tests: 3 });
    });

    it('counts confident dead code only: possible dynamic use and test_only_use findings are counted apart (DEADC-012)', async () => {
      await seedQuality(db);
      const dead = db.prepare('INSERT INTO metric_dead_code (commit_sha, path, symbol_id, reason, possible_dynamic_use) VALUES (?, ?, ?, ?, ?)');
      dead.run(COMMIT_A, 'src/tax.js', null, 'test_only_use', 0);
      dead.run(COMMIT_A, 'src/refunds.js', null, 'test_only_use', 1);
      dead.run(COMMIT_A, 'src/legacy.js', null, 'unused_private', 1);
      const s = getQualityStats(db, COMMIT_A);
      expect(s.deadCode).toEqual({
        count: 3, unreferencedExports: 1, unimportedFiles: 1, unusedPrivates: 1, possibleDynamicUse: 3, testOnlyUse: 2, total: 7,
      });
      expect(s.counts.deadCode).toBe(3);
      // The list still has every finding, with its reason and dynamic flag.
      const d = getDeadCode(db, COMMIT_A);
      expect(d.total).toBe(7);
      expect(d.findings).toHaveLength(7);
      expect(d.findings.filter((f) => f.reason === 'test_only_use').map((f) => [f.path, f.possibleDynamicUse])).toEqual([
        ['src/refunds.js', true],
        ['src/tax.js', false],
      ]);
    });

    it('returns zero counts and available: false for a commit without metrics', () => {
      seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'a.js', lines: 2 }] });
      const s = getQualityStats(db, COMMIT_B);
      expect(s.available).toBe(false);
      expect(s.counts).toEqual({ duplication: 0, deadCode: 0, smells: 0, docsTodos: 0, tests: 0 });
    });
  });

  describe('getDuplication', () => {
    it('returns verified groups with their stored match kind and shared token size, ranked by duplicated tokens', async () => {
      await seedQuality(db);
      const d = getDuplication(db, COMMIT_A);
      expect(d).toMatchObject({ available: true, algorithmVersion: DUPLICATION_VERSION, total: 2, returned: 2, capped: false });
      const [exact, renamed] = d.clusters;
      expect(exact).toMatchObject({ clusterId: 1, kind: 'exact', sharedTokens: 60, tokenCount: 60, lineCount: 7, instanceCount: 2 });
      expect(exact.instances).toEqual([
        expect.objectContaining({ path: 'src/orders.js', role: 'anchor', startLine: 1, endLine: 7, lines: 7, tokenCount: 60, source: 'available' }),
        expect.objectContaining({ path: 'src/refunds.js', role: 'member', matchKind: 'exact', startLine: 2, endLine: 8, lines: 7, tokenCount: 60 }),
      ]);
      expect(renamed).toMatchObject({ clusterId: 2, kind: 'structural', sharedTokens: 55 });
      expect(renamed.instances.map((i) => i.path)).toEqual(['src/orders.js', 'src/tax.js']);
      for (const c of d.clusters) expect(c).not.toHaveProperty('similarity');
    });

    it('answers legacy rows (no current analysis) as reanalysis required, never exact', async () => {
      await seedQuality(db);
      db.prepare("UPDATE metric_duplication_analysis SET algorithm_version = 'legacy'").run();
      expect(getDuplication(db, COMMIT_A)).toMatchObject({ available: false, reason: 'reanalysis_required', clusters: [] });
      expect(getQualityStats(db, COMMIT_A).duplication).toMatchObject({ available: false, clusters: 0, duplicatedLines: 0 });
    });

    it('returns an empty list without clusters', () => {
      seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'a.js', lines: 2 }] });
      expect(getDuplication(db, COMMIT_B).clusters).toEqual([]);
    });
  });

  describe('getDeadCode', () => {
    it('returns findings with reason, symbol name / lines and the dynamic-use flag', async () => {
      await seedQuality(db);
      const d = getDeadCode(db, COMMIT_A);
      expect(d.findings).toHaveLength(4);
      const by = (path) => d.findings.find((f) => f.path === path);
      expect(by('src/orders.js')).toMatchObject({
        reason: 'unreferenced_export', symbolName: 'b', symbolKind: 'function', startLine: 10, endLine: 10, possibleDynamicUse: true, likely: true,
      });
      expect(by('src/tax.js')).toMatchObject({ reason: 'unreferenced_export', symbolName: 'RATE', startLine: 8, endLine: 8, possibleDynamicUse: false });
      expect(by('src/refunds.js')).toMatchObject({ reason: 'unused_private', symbolName: 'total', startLine: 2, endLine: 8 });
      // Whole-file finding: no symbol, the whole file's lines.
      expect(by('src/legacy.js')).toMatchObject({ reason: 'unimported_file', symbolName: null, startLine: 1, endLine: 3, lines: 3 });
    });
  });

  describe('getSmells (Type Safety)', () => {
    it('returns every finding with its rule, severity, message and language, plus rule / language facets', async () => {
      await seedQuality(db);
      const s = getSmells(db, COMMIT_A);
      expect(s.total).toBe(4);
      expect(s.findings).toHaveLength(4);
      expect(s.findings[0]).toMatchObject({ path: 'src/app.py', line: 4, startLine: 4, endLine: 4, ruleId: 'py/bare-except', severity: 'warning', language: 'python', message: 'Bare except:' });
      expect(s.rules).toEqual([
        { ruleId: 'ts/any', count: 2 },
        { ruleId: 'py/bare-except', count: 1 },
        { ruleId: 'ts/eslint-disable', count: 1 },
      ]);
      expect(s.languages).toEqual([
        { language: 'typescript', count: 2 },
        { language: 'javascript', count: 1 },
        { language: 'python', count: 1 },
      ]);
    });

    it('filters by rule and by language (one value or a list)', async () => {
      await seedQuality(db);
      expect(getSmells(db, COMMIT_A, { rule: 'ts/any' }).findings.map((f) => f.line)).toEqual([2, 5]);
      expect(getSmells(db, COMMIT_A, { language: 'python' }).findings.map((f) => f.ruleId)).toEqual(['py/bare-except']);
      expect(getSmells(db, COMMIT_A, { language: ['javascript', 'python'] }).findings).toHaveLength(2);
      const both = getSmells(db, COMMIT_A, { rule: 'ts/any', language: 'python' });
      expect(both.findings).toEqual([]);
      expect(both.total).toBe(0);
      // Facets stay unfiltered so the UI can offer every rule and language.
      expect(both.rules).toHaveLength(3);
    });
  });

  describe('getDocsTodos', () => {
    it('returns TODO rows with tag, text, line and age from blame, generated files excluded', async () => {
      await seedQuality(db);
      const d = getDocsTodos(db, COMMIT_A, { nowSeconds: NOW });
      expect(d.todos).toEqual([
        expect.objectContaining({ path: 'src/orders.js', line: 8, startLine: 8, endLine: 8, tag: 'TODO', text: 'paginate this', authorName: 'Ada', ageDays: 800 }),
        expect.objectContaining({ path: 'src/refunds.js', line: 9, startLine: 9, endLine: 9, tag: 'FIXME', text: 'race on refund', authorName: 'Bob', ageDays: 10 }),
      ]);
      expect(d.todos[0].authoredAt).toBe(NOW - 800 * DAY);
      expect(d.tags).toEqual([
        { tag: 'FIXME', count: 1 },
        { tag: 'TODO', count: 1 },
      ]);
    });

    it('has a null age when the file was not blamed', async () => {
      await seedQuality(db, { history: false });
      const d = getDocsTodos(db, COMMIT_A, { nowSeconds: NOW });
      expect(d.todos.map((r) => r.ageDays)).toEqual([null, null]);
    });

    it('returns no undocumented-export list (DUPACC-008)', async () => {
      await seedQuality(db);
      const d = getDocsTodos(db, COMMIT_A, { nowSeconds: NOW });
      expect(d).not.toHaveProperty('undocumented');
      expect(Object.keys(d).sort()).toEqual(['available', 'commitSha', 'nowSeconds', 'tags', 'todos']);
    });
  });

  describe('getUntestedFiles (Tests tab)', () => {
    it('returns source files without tests sorted by churn descending, unknown churn last', async () => {
      await seedQuality(db);
      const r = getUntestedFiles(db, COMMIT_A);
      expect(r.files.map((f) => f.path)).toEqual(['src/tax.js', 'src/refunds.js', 'src/legacy.js']);
      expect(r.files[0]).toMatchObject({ path: 'src/tax.js', churnCommits: 9, churnLines: 10, startLine: 1, endLine: 8, lines: 8, language: 'javascript' });
      expect(r.files[2]).toMatchObject({ churnCommits: null });
      expect(r).toMatchObject({ untestedFiles: 3, sourceFiles: 4, testFiles: 1 });
    });

    it('honours a limit', async () => {
      await seedQuality(db);
      expect(getUntestedFiles(db, COMMIT_A, { limit: 1 }).files.map((f) => f.path)).toEqual(['src/tax.js']);
    });
  });

  it('gives every finding a path and a line range', async () => {
    await seedQuality(db);
    const findings = [
      ...getDuplication(db, COMMIT_A).clusters.flatMap((c) => c.instances),
      ...getDeadCode(db, COMMIT_A).findings,
      ...getSmells(db, COMMIT_A).findings,
      ...getDocsTodos(db, COMMIT_A, { nowSeconds: NOW }).todos,
      ...getUntestedFiles(db, COMMIT_A).files,
    ];
    expect(findings.length).toBeGreaterThan(10);
    for (const f of findings) {
      expect(typeof f.path).toBe('string');
      expect(Number.isInteger(f.startLine), f.path).toBe(true);
      expect(Number.isInteger(f.endLine), f.path).toBe(true);
      expect(f.endLine).toBeGreaterThanOrEqual(f.startLine);
    }
  });
});
