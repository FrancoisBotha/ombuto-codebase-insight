// Dead-code baseline of a stored insight.db (DEADC-001, epic 39 §5.1).
//
//   node scripts/deadcode-baseline.mjs <insight.db> [--commit <sha>] [--depth <n>] [--top <n>] [--json]
//
// Prints the metric_dead_code findings of one commit (default: the latest
// pipeline_run with status 'done', else the most recently analysed snapshot)
// by reason, by reason and possible_dynamic_use, by top folder (the file's
// folder cut to --depth segments, default 2), and the findings that lie in a
// test path (fileMetrics.isTestPath). The database is opened read-only; the
// script never writes. The epic 39 closeout compares its before / after runs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { isTestPath } from '../src/worker/transform/fileMetrics.js';

const DEFAULT_DEPTH = 2;
const DEFAULT_TOP = 15;

/** The commit to report: the latest done run's, else the latest analysed snapshot's, or null. */
function latestCommit(db) {
  const run = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  if (run) return run.commit_sha;
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, committed_at DESC LIMIT 1').get()?.commit_sha ?? null;
}

/** The file's folder cut to `depth` segments; '.' for a file at the root. */
export function folderOf(filePath, depth = DEFAULT_DEPTH) {
  const dirs = filePath.split('/').filter(Boolean).slice(0, -1);
  return dirs.length === 0 ? '.' : dirs.slice(0, Math.max(1, depth)).join('/');
}

const byCountThenKey = (key) => (a, b) => b.count - a.count || (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0);

function countBy(rows, keyOf) {
  const counts = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return counts;
}

/**
 * The dead-code baseline of one commit.
 *
 * @param {import('better-sqlite3').Database} db  an insight.db (open it read-only)
 * @param {{commitSha?: string|null, depth?: number, top?: number}} [opts]
 * @returns {{commitSha: string|null, total: number,
 *            byReason: Array<{reason: string, count: number}>,
 *            byDynamicUse: Array<{reason: string, possibleDynamicUse: number, count: number}>,
 *            topFolders: Array<{folder: string, count: number}>,
 *            inTestPaths: Array<{reason: string, count: number}>}}
 */
export function deadCodeBaseline(db, { commitSha = null, depth = DEFAULT_DEPTH, top = DEFAULT_TOP } = {}) {
  const sha = commitSha ?? latestCommit(db);
  const rows = sha === null ? [] : db.prepare('SELECT path, reason, possible_dynamic_use AS flag FROM metric_dead_code WHERE commit_sha = ?').all(sha);

  const byReason = [...countBy(rows, (r) => r.reason)].map(([reason, count]) => ({ reason, count })).sort(byCountThenKey('reason'));
  const byDynamicUse = [...countBy(rows, (r) => `${r.reason}\u0000${r.flag}`)]
    .map(([k, count]) => {
      const [reason, flag] = k.split('\u0000');
      return { reason, possibleDynamicUse: Number(flag), count };
    })
    .sort((a, b) => (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : a.possibleDynamicUse - b.possibleDynamicUse));
  const topFolders = [...countBy(rows, (r) => folderOf(r.path, depth))]
    .map(([folder, count]) => ({ folder, count }))
    .sort(byCountThenKey('folder'))
    .slice(0, top);
  const inTestPaths = [...countBy(rows.filter((r) => isTestPath(r.path)), (r) => r.reason)]
    .map(([reason, count]) => ({ reason, count }))
    .sort(byCountThenKey('reason'));

  return { commitSha: sha, total: rows.length, byReason, byDynamicUse, topFolders, inTestPaths };
}

const row = (label, count, width) => `  ${label.padEnd(width)}  ${String(count).padStart(6)}`;
const widthOf = (labels) => Math.max(10, ...labels.map((l) => l.length));

/** The report as plain text. */
export function formatBaseline(report) {
  const out = [`Dead-code baseline for commit ${report.commitSha ?? '(none analysed)'}`, `Total findings: ${report.total}`, ''];
  const section = (title, items) => {
    out.push(title);
    if (items.length === 0) out.push('  (none)');
    const w = widthOf(items.map((i) => i[0]));
    for (const [label, count] of items) out.push(row(label, count, w));
    out.push('');
  };
  section('By reason:', report.byReason.map((r) => [r.reason, r.count]));
  section(
    'By reason and possible_dynamic_use:',
    report.byDynamicUse.map((r) => [`${r.reason} possible_dynamic_use=${r.possibleDynamicUse}`, r.count]),
  );
  section('Top folders:', report.topFolders.map((r) => [r.folder, r.count]));
  section('In test paths (isTestPath):', report.inTestPaths.map((r) => [r.reason, r.count]));
  return out.join('\n');
}

const USAGE = 'Usage: node scripts/deadcode-baseline.mjs <insight.db> [--commit <sha>] [--depth <n>] [--top <n>] [--json]';

function parseArgs(argv) {
  const opts = { file: null, commitSha: null, depth: DEFAULT_DEPTH, top: DEFAULT_TOP, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--commit') opts.commitSha = argv[++i] ?? null;
    else if (a === '--depth') opts.depth = Number(argv[++i]);
    else if (a === '--top') opts.top = Number(argv[++i]);
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else if (opts.file === null) opts.file = a;
    else throw new Error(`Unexpected argument ${a}`);
  }
  if (opts.file === null) throw new Error('No insight.db given');
  if (!Number.isInteger(opts.depth) || opts.depth < 1 || !Number.isInteger(opts.top) || opts.top < 1) {
    throw new Error('--depth and --top take a positive integer');
  }
  return opts;
}

function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  let db;
  try {
    db = new Database(opts.file, { readonly: true, fileMustExist: true });
  } catch (err) {
    console.error(`Cannot open ${opts.file}: ${err.message}`);
    return 1;
  }
  try {
    const report = deadCodeBaseline(db, opts);
    console.log(opts.json ? JSON.stringify(report, null, 2) : formatBaseline(report));
    return 0;
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = main(process.argv.slice(2));
}
