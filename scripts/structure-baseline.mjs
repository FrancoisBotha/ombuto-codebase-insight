// Structure-signal baseline of a stored insight.db (STRAC-007, epic 48 closeout).
//
//   node scripts/structure-baseline.mjs <insight.db> [--commit <sha>] [--module <path>]... [--top <n>] [--json]
//
// Prints, for one commit (default: the latest pipeline_run with status
// 'done', else the most recently analysed snapshot): the module cycles, the
// test-only module edges, the structure sub-score and its detail, the module
// count and the modules named with --module (present or not, LOC, files), the
// co-change pairs and how many of them have a package.json,
// package-lock.json or .snap path, the strongest hidden-coupling pairs
// (has_import_edge = 0, by confidence x co_commits) and the first stored
// hidden-coupling risk. Works on databases from before epic 48 too (no
// test_only column: no test-only edges). The database is opened read-only;
// the script never writes. The epic 48 closeout compares its before / after
// runs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';

const DEFAULT_TOP = 5;

/** The commit to report: the latest done run's, else the latest analysed snapshot's, or null. */
function latestCommit(db) {
  const run = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  if (run) return run.commit_sha;
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, committed_at DESC LIMIT 1').get()?.commit_sha ?? null;
}

/** True for a package.json, package-lock.json or .snap path (the epic 48 audit's co-change noise). */
export function isManifestNoise(filePath) {
  const base = filePath.split('/').pop();
  return base === 'package.json' || base === 'package-lock.json' || base.endsWith('.snap');
}

const hasColumn = (db, table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);

/**
 * The structure signals of one commit.
 *
 * @param {import('better-sqlite3').Database} db  an insight.db (open it read-only)
 * @param {{commitSha?: string|null, modules?: string[], top?: number}} [opts]
 */
export function structureBaseline(db, { commitSha = null, modules = [], top = DEFAULT_TOP } = {}) {
  const sha = commitSha ?? latestCommit(db);
  const cycles = db.prepare('SELECT count(*) AS n FROM metric_cycle WHERE commit_sha = ?').get(sha).n;
  const cycleModules = db
    .prepare('SELECT module_path FROM metric_module WHERE commit_sha = ? AND cycle_id IS NOT NULL ORDER BY module_path')
    .all(sha)
    .map((r) => r.module_path);
  const testOnlyEdges = hasColumn(db, 'metric_module_edge', 'test_only')
    ? db
        .prepare(
          `SELECT from_module AS "from", to_module AS "to", import_count AS importCount
             FROM metric_module_edge WHERE commit_sha = ? AND test_only = 1 ORDER BY from_module, to_module`,
        )
        .all(sha)
    : [];
  const sub = db.prepare("SELECT score, detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'structure'").get(sha);
  const structure = sub ? { score: sub.score, ...JSON.parse(sub.detail ?? '{}') } : null;
  const moduleCount = db.prepare('SELECT count(*) AS n FROM metric_module WHERE commit_sha = ?').get(sha).n;
  const moduleRow = db.prepare('SELECT loc, file_count FROM metric_module WHERE commit_sha = ? AND module_path = ?');
  const watchedModules = modules.map((p) => {
    const m = moduleRow.get(sha, p);
    return { path: p, present: Boolean(m), loc: m?.loc ?? null, fileCount: m?.file_count ?? null };
  });
  const pairs = db.prepare('SELECT path_a, path_b, co_commits, confidence, has_import_edge FROM metric_cochange WHERE commit_sha = ?').all(sha);
  const noisePairs = pairs.filter((p) => isManifestNoise(p.path_a) || isManifestNoise(p.path_b)).length;
  const topHiddenCoupling = pairs
    .filter((p) => p.has_import_edge === 0)
    .sort((a, b) => b.confidence * b.co_commits - a.confidence * a.co_commits || (a.path_a < b.path_a ? -1 : a.path_a > b.path_a ? 1 : 0))
    .slice(0, top)
    .map((p) => ({ pathA: p.path_a, pathB: p.path_b, coCommits: p.co_commits, confidence: Math.round(p.confidence * 1000) / 1000 }));
  const risk = db
    .prepare("SELECT title FROM report_risk WHERE commit_sha = ? AND title LIKE 'Hidden coupling:%' ORDER BY rank LIMIT 1")
    .get(sha);

  return {
    commitSha: sha,
    cycles,
    cycleModules,
    testOnlyEdges,
    structure,
    moduleCount,
    watchedModules,
    cochangePairs: pairs.length,
    noisePairs,
    topHiddenCoupling,
    topHiddenCouplingRisk: risk?.title ?? null,
  };
}

/** The report as plain text. */
export function formatStructureBaseline(r) {
  const lines = [`commit: ${r.commitSha}`, `cycles: ${r.cycles}`, `modules in cycles: ${r.cycleModules.join(', ') || '-'}`];
  lines.push(`test-only module edges: ${r.testOnlyEdges.length}`);
  for (const e of r.testOnlyEdges) lines.push(`  ${e.from} -> ${e.to} (${e.importCount})`);
  if (r.structure) {
    lines.push(`structure sub-score: ${r.structure.score}`);
    for (const [k, v] of Object.entries(r.structure)) if (k !== 'score') lines.push(`  ${k}: ${v}`);
  } else lines.push('structure sub-score: -');
  lines.push(`modules: ${r.moduleCount}`);
  for (const m of r.watchedModules) lines.push(`  ${m.path}: ${m.present ? `${m.loc} loc, ${m.fileCount} files` : 'no row'}`);
  lines.push(`co-change pairs: ${r.cochangePairs} (package.json / package-lock.json / .snap: ${r.noisePairs})`);
  lines.push('strongest hidden-coupling pairs:');
  for (const p of r.topHiddenCoupling) lines.push(`  ${p.pathA} <-> ${p.pathB} (${p.coCommits} commits, confidence ${p.confidence})`);
  lines.push(`first hidden-coupling risk: ${r.topHiddenCouplingRisk ?? '-'}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { file: null, commitSha: null, modules: [], top: DEFAULT_TOP, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--commit') args.commitSha = argv[++i];
    else if (a === '--module') args.modules.push(argv[++i]);
    else if (a === '--top') args.top = Number(argv[++i]);
    else if (a === '--json') args.json = true;
    else args.file = a;
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error('usage: node scripts/structure-baseline.mjs <insight.db> [--commit <sha>] [--module <path>]... [--top <n>] [--json]');
    process.exit(2);
  }
  const db = new Database(args.file, { readonly: true, fileMustExist: true });
  try {
    const report = structureBaseline(db, args);
    console.log(args.json ? JSON.stringify(report, null, 2) : formatStructureBaseline(report));
  } finally {
    db.close();
  }
}
