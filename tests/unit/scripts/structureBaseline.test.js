// scripts/structure-baseline.mjs (STRAC-007, epic 48 closeout): the structure
// signals of a stored insight.db — cycles, test-only module edges, the
// structure sub-score detail, modules, co-change noise and the strongest
// hidden-coupling pairs — for the latest analysed commit, opened read-only.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { structureBaseline, formatStructureBaseline, isManifestNoise } from '../../../scripts/structure-baseline.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/structure-baseline.mjs');
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

describe('structure-baseline', () => {
  let repoDir;
  let userDataPath;
  let dbFile;

  beforeAll(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-structure-repo-'));
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-structure-ud-'));
    const db = openInsightDb(repoDir, { userDataPath });
    const snap = db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)');
    snap.run(OLD, 'main', 1, 1);
    snap.run(NEW, 'main', 2, 2);
    const run = db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, ?, ?, ?)');
    run.run(OLD, 1, 2, 'done');
    run.run(NEW, 3, 4, 'done');

    const mod = db.prepare(
      'INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id) VALUES (?, ?, ?, ?, 0, 0, NULL, 1, ?)',
    );
    mod.run(NEW, 'packages/a', 3, 300, null);
    mod.run(NEW, 'packages/b', 2, 200, null);
    mod.run(NEW, 'website', 1, 50, null);
    mod.run(OLD, 'packages/a', 3, 300, 1);
    mod.run(OLD, 'packages/b', 2, 200, 1);
    mod.run(OLD, '.github', 1, 10, null);

    const edge = db.prepare(
      'INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle, test_only) VALUES (?, ?, ?, ?, ?, ?)',
    );
    edge.run(NEW, 'packages/a', 'packages/b', 1, 0, 1);
    edge.run(NEW, 'packages/b', 'packages/a', 2, 0, 1);
    edge.run(NEW, 'website', 'packages/a', 4, 0, 0);
    edge.run(OLD, 'packages/a', 'packages/b', 1, 1, 0);
    edge.run(OLD, 'packages/b', 'packages/a', 2, 1, 0);

    db.prepare('INSERT INTO metric_cycle (commit_sha, cycle_id, module_count, edge_count) VALUES (?, 1, 2, 2)').run(OLD);

    const co = db.prepare(
      'INSERT INTO metric_cochange (commit_sha, path_a, path_b, co_commits, support, confidence, has_import_edge) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    co.run(NEW, 'packages/a/src/x.ts', 'packages/b/src/y.ts', 10, 0.1, 0.9, 0);
    co.run(NEW, 'packages/a/src/p.ts', 'packages/a/src/q.ts', 6, 0.05, 0.5, 0);
    co.run(NEW, 'packages/a/src/x.ts', 'packages/a/src/z.ts', 8, 0.08, 0.8, 1);
    co.run(OLD, 'package-lock.json', 'packages/a/package.json', 50, 0.5, 0.95, 0);
    co.run(OLD, 'a/__snapshots__/A.test.tsx.snap', 'b/__snapshots__/B.test.tsx.snap', 20, 0.2, 0.9, 0);
    co.run(OLD, 'packages/a/src/x.ts', 'packages/b/src/y.ts', 10, 0.1, 0.5, 0);

    db.prepare('INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count, author_count, active_author_count, languages, test_file_count, source_file_count, untested_file_count) VALUES (?, 1, 80, ?, 1, 1, 1, 1, 1, ?, 0, 0, 0)').run(NEW, 'v', '{}');
    db.prepare('INSERT INTO report_subscore (commit_sha, score_key, score, weight, detail) VALUES (?, ?, ?, ?, ?)').run(
      NEW,
      'structure',
      100,
      0.15,
      JSON.stringify({ modules: 3, loc: 550, modules_in_cycles: 0, loc_in_cycles: 0, cycles: 0, largest_cycle: 0, hidden_coupling_pairs: 2 }),
    );
    db.prepare(
      'INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(NEW, 4, 'structure', 'medium', 'Hidden coupling: packages/a/src/x.ts and packages/b/src/y.ts', 'd', 'file', 'packages/a/src/x.ts');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    dbFile = insightDbPath(repoId(repoDir), { userDataPath });
  });
  afterAll(() => {
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  const open = async () => {
    const { default: Database } = await import('better-sqlite3');
    return new Database(dbFile, { readonly: true });
  };

  it('flags package.json, package-lock.json and .snap paths as manifest noise', () => {
    expect(isManifestNoise('package.json')).toBe(true);
    expect(isManifestNoise('website/package-lock.json')).toBe(true);
    expect(isManifestNoise('a/__snapshots__/A.test.tsx.snap')).toBe(true);
    expect(isManifestNoise('packages/a/src/package.ts')).toBe(false);
  });

  it('reports cycles, test-only edges, the structure detail and modules of the latest commit', async () => {
    const db = await open();
    try {
      const r = structureBaseline(db, { modules: ['website', '.github'] });
      expect(r.commitSha).toBe(NEW);
      expect(r.cycles).toBe(0);
      expect(r.cycleModules).toEqual([]);
      expect(r.testOnlyEdges).toEqual([
        { from: 'packages/a', to: 'packages/b', importCount: 1 },
        { from: 'packages/b', to: 'packages/a', importCount: 2 },
      ]);
      expect(r.structure).toMatchObject({ score: 100, loc_in_cycles: 0, hidden_coupling_pairs: 2 });
      expect(r.moduleCount).toBe(3);
      expect(r.watchedModules).toEqual([
        { path: 'website', present: true, loc: 50, fileCount: 1 },
        { path: '.github', present: false, loc: null, fileCount: null },
      ]);
      expect(r.cochangePairs).toBe(3);
      expect(r.noisePairs).toBe(0);
      expect(r.topHiddenCoupling[0]).toMatchObject({ pathA: 'packages/a/src/x.ts', pathB: 'packages/b/src/y.ts', coCommits: 10 });
      expect(r.topHiddenCouplingRisk).toBe('Hidden coupling: packages/a/src/x.ts and packages/b/src/y.ts');
    } finally {
      db.close();
    }
  });

  it('reports an earlier commit on request, with the cycle and the manifest noise', async () => {
    const db = await open();
    try {
      const r = structureBaseline(db, { commitSha: OLD, modules: ['.github'] });
      expect(r.cycles).toBe(1);
      expect(r.cycleModules).toEqual(['packages/a', 'packages/b']);
      expect(r.testOnlyEdges).toEqual([]);
      expect(r.structure).toBeNull();
      expect(r.watchedModules[0]).toMatchObject({ path: '.github', present: true });
      expect(r.noisePairs).toBe(2);
      expect(r.topHiddenCoupling[0].pathA).toBe('package-lock.json');
      expect(r.topHiddenCouplingRisk).toBeNull();
    } finally {
      db.close();
    }
  });

  it('formats a plain-text report', async () => {
    const db = await open();
    try {
      const text = formatStructureBaseline(structureBaseline(db, { modules: ['website'] }));
      expect(text).toContain('cycles: 0');
      expect(text).toContain('loc_in_cycles: 0');
      expect(text).toContain('packages/a -> packages/b');
    } finally {
      db.close();
    }
  });

  it('runs from the command line without changing the database', () => {
    const before = sha256(dbFile);
    const out = execFileSync(process.execPath, [SCRIPT, dbFile, '--json', '--module', 'website'], { encoding: 'utf8' });
    const r = JSON.parse(out);
    expect(r.commitSha).toBe(NEW);
    expect(r.watchedModules[0].path).toBe('website');
    expect(sha256(dbFile)).toBe(before);
  });
});
