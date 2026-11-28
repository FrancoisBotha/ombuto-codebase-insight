// Quality-score baseline of a stored insight.db (TSAFE-001, epic 40 §4.1).
//
//   node scripts/quality-baseline.mjs <insight.db> [--commit <sha>] [--json]
//
// Prints, for one commit (default: the latest pipeline_run with status
// 'done', else the most recently analysed snapshot), each quality part and
// its weight, the inputs behind them and the quality score:
//
//   - files: source files (metric_file.has_test not NULL), test files
//     (is_test = 1), tested (has_test = 1) and untested (has_test = 0) files;
//   - smells: metric_smell findings by severity and by (rule, severity), the
//     distinct (path, rule) pairs counted once at their highest severity (the
//     TSAFE-005 scoring input until XLAP-026 replaced the smells part with the
//     antipatterns part; listed, not scored), and the findings that lie in a
//     test path (fileMetrics.isTestPath, the TSAFE-003 exclusion);
//   - dead code, TODOs and duplication as the quality provider reads them.
//
// The parts and score come from the Load reporting quality provider
// (src/worker/report/providers.js), so they match what the pipeline stores;
// the stored report_subscore row is printed next to it when there is one.
// The database is opened read-only; the script never writes to it. A
// database stored at an older schema version (the current code's queries
// would fail on it) is backed up to a temporary copy, the copy is migrated
// in place (insightDb.migrateInPlace, what the app's next open does) and
// read, and the copy is deleted; the output names the stored version. The
// epic 40 closeout compares its before / after runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { DEFAULT_DDL_PATH, SCHEMA_VERSION, canMigrateInPlace, migrateInPlace } from '../src/shared/db/insightDb.js';
import { SUBSCORE_PROVIDERS } from '../src/worker/report/providers.js';
import { SMELL_POINTS } from '../src/shared/report/healthScore.js';
import { isTestPath } from '../src/worker/transform/fileMetrics.js';

const SEVERITIES = ['error', 'warning', 'info'];
const SEVERITY_RANK = { error: 3, warning: 2, info: 1 };

/** The commit to report: the latest done run's, else the latest analysed snapshot's, or null. */
function latestCommit(db) {
  const run = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  if (run) return run.commit_sha;
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, committed_at DESC LIMIT 1').get()?.commit_sha ?? null;
}

/** The commit's metric_file rows in the shape the Load reporting stage passes to providers. */
function loadFiles(db, sha) {
  return db
    .prepare('SELECT path, language, loc, is_test, has_test, todo_count FROM metric_file WHERE commit_sha = ? ORDER BY path')
    .all(sha)
    .map((r) => ({ path: r.path, language: r.language, loc: r.loc, isTest: r.is_test === 1, hasTest: r.has_test, todoCount: r.todo_count }));
}

function fileCounts(files) {
  const c = { sourceFiles: 0, testFiles: 0, testedFiles: 0, untestedFiles: 0, sourceLoc: 0 };
  for (const f of files) {
    if (f.isTest) c.testFiles++;
    if (f.hasTest === null || f.hasTest === undefined) continue;
    c.sourceFiles++;
    c.sourceLoc += f.loc;
    if (f.hasTest === 0) c.untestedFiles++;
    else c.testedFiles++;
  }
  return c;
}

const zeroSeverities = () => ({ error: 0, warning: 0, info: 0 });

function smellCounts(db, sha) {
  const rows = db.prepare('SELECT path, rule_id, severity, COUNT(*) AS n FROM metric_smell WHERE commit_sha = ? GROUP BY path, rule_id, severity').all(sha);
  const bySeverity = zeroSeverities();
  const byRule = new Map();
  const pairs = new Map();
  let total = 0;
  let inTests = 0;
  const testPairs = new Set();
  for (const r of rows) {
    total += r.n;
    if (r.severity in bySeverity) bySeverity[r.severity] += r.n;
    const ruleKey = `${r.rule_id}\u0000${r.severity}`;
    const rule = byRule.get(ruleKey) ?? { ruleId: r.rule_id, severity: r.severity, count: 0, files: 0 };
    rule.count += r.n;
    rule.files++;
    byRule.set(ruleKey, rule);
    const pairKey = `${r.path}\u0000${r.rule_id}`;
    const prev = pairs.get(pairKey);
    if (prev === undefined || (SEVERITY_RANK[r.severity] ?? 0) > (SEVERITY_RANK[prev] ?? 0)) pairs.set(pairKey, r.severity);
    if (isTestPath(r.path)) {
      inTests += r.n;
      testPairs.add(pairKey);
    }
  }
  const pairSeverities = zeroSeverities();
  for (const s of pairs.values()) if (s in pairSeverities) pairSeverities[s]++;
  const sevOrder = (s) => SEVERITIES.indexOf(s) === -1 ? SEVERITIES.length : SEVERITIES.indexOf(s);
  return {
    total,
    bySeverity,
    byRule: [...byRule.values()].sort(
      (a, b) => b.count - a.count || (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0) || sevOrder(a.severity) - sevOrder(b.severity),
    ),
    fileRulePairs: { total: pairs.size, bySeverity: pairSeverities },
    inTestPaths: { total: inTests, fileRulePairs: testPairs.size },
  };
}

function storedQuality(db, sha) {
  const row = db
    .prepare(
      `SELECT s.score, s.weight, r.weights_version FROM report_subscore s JOIN report_snapshot r ON r.commit_sha = s.commit_sha
        WHERE s.commit_sha = ? AND s.score_key = 'quality'`,
    )
    .get(sha);
  return row ? { score: row.score, weight: row.weight, weightsVersion: row.weights_version } : null;
}

/**
 * The quality baseline of one commit.
 *
 * @param {import('better-sqlite3').Database} db  an insight.db (open it read-only)
 * @param {{commitSha?: string|null}} [opts]
 * @returns {{commitSha: string|null,
 *            files: {sourceFiles: number, testFiles: number, testedFiles: number, untestedFiles: number, sourceLoc: number},
 *            smells: {total: number, bySeverity: object, byRule: Array<{ruleId: string, severity: string, count: number, files: number}>,
 *                     fileRulePairs: {total: number, bySeverity: object}, inTestPaths: {total: number, fileRulePairs: number}},
 *            quality: {score: number|null, parts: object|null, partWeights: object|null, inputs: object|null},
 *            stored: {score: number, weight: number, weightsVersion: string}|null}}
 */
export function qualityBaseline(db, { commitSha = null } = {}) {
  const sha = commitSha ?? latestCommit(db);
  const files = sha === null ? [] : loadFiles(db, sha);
  const smells =
    sha === null
      ? { total: 0, bySeverity: zeroSeverities(), byRule: [], fileRulePairs: { total: 0, bySeverity: zeroSeverities() }, inTestPaths: { total: 0, fileRulePairs: 0 } }
      : smellCounts(db, sha);
  const provider = SUBSCORE_PROVIDERS.find((p) => p.key === 'quality');
  const result = sha === null ? null : provider.compute({ db, commitSha: sha, files });
  const d = result?.detail;
  const quality = d
    ? {
        score: result.score,
        parts: d.parts,
        partWeights: d.part_weights,
        inputs: {
          deadCode: d.dead_code,
          deadCodePossibleDynamicUse: d.dead_code_possible_dynamic_use,
          deadCodeTestOnlyUse: d.dead_code_test_only_use,
          todos: d.todos,
          smells: d.smells,
          antipatterns: d.antipatterns,
          duplication: d.duplication,
        },
      }
    : { score: null, parts: null, partWeights: null, inputs: null };
  return { commitSha: sha, files: fileCounts(files), smells, quality, stored: sha === null ? null : storedQuality(db, sha) };
}

const fmt = (v) => (v === null || v === undefined ? '-' : typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(2) : String(v));
const kv = (label, value, w = 22) => `  ${`${label}:`.padEnd(w)} ${fmt(value)}`;
const sev = (s) => SEVERITIES.map((k) => `${k} ${s[k]}`).join(', ');

/** The report as plain text. */
export function formatQualityBaseline(r) {
  const out = [`Quality baseline for commit ${r.commitSha ?? '(none analysed)'}`];
  if (r.schema?.migratedCopy) {
    out.push(`Stored at schema ${r.schema.stored}; read through a temporary copy migrated to schema ${r.schema.current} (the original is unchanged).`);
  }
  out.push('');
  const f = r.files;
  out.push('Files:', kv('Source files', f.sourceFiles), kv('Test files', f.testFiles), kv('Tested files', f.testedFiles), kv('Untested files', f.untestedFiles), kv('Source LOC', f.sourceLoc), '');

  const s = r.smells;
  const points = SEVERITIES.reduce((n, k) => n + s.bySeverity[k] * SMELL_POINTS[k], 0);
  const pairPoints = SEVERITIES.reduce((n, k) => n + s.fileRulePairs.bySeverity[k] * SMELL_POINTS[k], 0);
  const perFile = (p) => (f.sourceFiles > 0 ? p / f.sourceFiles : null);
  out.push(
    'Smells:',
    kv('Findings', s.total),
    kv('By severity', sev(s.bySeverity)),
    kv('Points', points),
    kv('Points per source file', perFile(points)),
    kv('File-rule pairs', s.fileRulePairs.total),
    kv('Pairs by max severity', sev(s.fileRulePairs.bySeverity)),
    kv('Pair points', pairPoints),
    kv('Pair points per file', perFile(pairPoints)),
    kv('Scored', 'no (the antipatterns part replaced smells, XLAP-026)'),
    kv('In test paths', `${s.inTestPaths.total} findings, ${s.inTestPaths.fileRulePairs} file-rule pairs`),
    '',
    'Smells by rule:',
  );
  if (s.byRule.length === 0) out.push('  (none)');
  const w = Math.max(10, ...s.byRule.map((x) => x.ruleId.length));
  for (const x of s.byRule) out.push(`  ${x.ruleId.padEnd(w)}  ${x.severity.padEnd(7)}  ${String(x.count).padStart(7)}  in ${x.files} files`);
  out.push('');

  const q = r.quality;
  if (q.inputs) {
    const dup = q.inputs.duplication;
    out.push(
      'Other inputs:',
      kv('Dead code (confident)', q.inputs.deadCode),
      kv('Dead code dynamic use', q.inputs.deadCodePossibleDynamicUse),
      kv('Dead code test-only', q.inputs.deadCodeTestOnlyUse),
      kv('TODOs', q.inputs.todos),
      kv('Duplication', dup.status === 'unavailable' ? 'unavailable' : `${dup.duplicated_lines} of ${dup.eligible_lines} lines (${dup.status})`),
      '',
      'Quality parts (part, value, weight):',
    );
    for (const [k, v] of Object.entries(q.parts)) out.push(`  ${k.padEnd(12)}  ${fmt(v).padStart(6)}  ${fmt(q.partWeights[k] ?? null).padStart(6)}`);
    out.push('');
  }
  out.push(`Quality score: ${fmt(q.score)}`);
  if (r.stored) out.push(`Stored quality score: ${fmt(r.stored.score)} (weights ${r.stored.weightsVersion})`);
  return out.join('\n');
}

const USAGE = 'Usage: node scripts/quality-baseline.mjs <insight.db> [--commit <sha>] [--json]';

function parseArgs(argv) {
  const opts = { file: null, commitSha: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') opts.json = true;
    else if (a === '--commit') opts.commitSha = argv[++i] ?? null;
    else if (a.startsWith('--')) throw new Error(`Unknown option ${a}`);
    else if (opts.file === null) opts.file = a;
    else throw new Error(`Unexpected argument ${a}`);
  }
  if (opts.file === null) throw new Error('No insight.db given');
  return opts;
}

/**
 * Opens `file` read-only for the baseline. At an older schema version the
 * database is backed up to a temporary copy, which is migrated and opened
 * instead; `close()` deletes it. The original is never written.
 *
 * @returns {Promise<{db: import('better-sqlite3').Database, schema: {stored: number|null, current: number, migratedCopy: boolean}, close: () => void}>}
 */
export async function openForBaseline(file) {
  const src = new Database(file, { readonly: true, fileMustExist: true });
  const raw = src.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get() ?? null;
  const stored = raw === null ? null : Number(raw);
  if (stored === SCHEMA_VERSION || !canMigrateInPlace(raw)) {
    return { db: src, schema: { stored, current: SCHEMA_VERSION, migratedCopy: false }, close: () => src.close() };
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quality-baseline-'));
  const copy = path.join(dir, 'insight.db');
  try {
    await src.backup(copy);
  } finally {
    src.close();
  }
  const db = new Database(copy);
  const close = () => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  try {
    migrateInPlace(db, raw, DEFAULT_DDL_PATH);
  } catch (err) {
    close();
    throw err;
  }
  return { db, schema: { stored, current: SCHEMA_VERSION, migratedCopy: true }, close };
}

async function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`${err.message}\n${USAGE}`);
    return 2;
  }
  let opened;
  try {
    opened = await openForBaseline(opts.file);
  } catch (err) {
    console.error(`Cannot open ${opts.file}: ${err.message}`);
    return 1;
  }
  try {
    const report = { ...qualityBaseline(opened.db, opts), schema: opened.schema };
    console.log(opts.json ? JSON.stringify(report, null, 2) : formatQualityBaseline(report));
    return 0;
  } finally {
    opened.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
