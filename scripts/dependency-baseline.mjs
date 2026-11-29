// Dependency check baseline of a stored insight.db (DEPCK-006, epic 47 closeout).
//
//   node scripts/dependency-baseline.mjs <insight.db> [--commit <sha>] [--top <n>] [--json]
//
// Prints, for one commit (default: the latest pipeline_run with status
// 'done', else the most recently analysed snapshot): the deps_secrets stage
// status, duration and warning of the latest run for that commit; package
// versions (merged across lockfiles, as the Dependencies screen counts them)
// with both not-checked counts (advisories: check_status; registry:
// registry_status); the direct dependencies the registry did and did not
// answer for; the dependencies sub-score and its detail; and the shareable
// report's Outdated packages sentence and first rows (whether each is a
// direct dependency). The database is opened read-only; the script never
// writes. The epic 47 closeout compares its before / after runs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { getDependencies } from '../src/main/queries/dependencyQueries.js';
import { buildReportModel } from '../src/main/report/reportModel.js';
import { dependencyCheckText } from '../src/shared/report/dependencyCheckText.js';

const DEFAULT_TOP = 10;

/** The commit to report: the latest done run's, else the latest analysed snapshot's, or null. */
function latestCommit(db) {
  const run = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  if (run) return run.commit_sha;
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, committed_at DESC LIMIT 1').get()?.commit_sha ?? null;
}

const keyOf = (p) => `${p.ecosystem}\u0000${p.package}\u0000${p.version}`;

function stageOf(db, sha) {
  const s = db
    .prepare(
      `SELECT s.status, s.started_at, s.finished_at, s.error
         FROM pipeline_stage s JOIN pipeline_run r ON r.id = s.run_id
        WHERE r.commit_sha = ? AND s.stage = 'deps_secrets'
        ORDER BY r.id DESC LIMIT 1`,
    )
    .get(sha);
  if (!s) return null;
  const durationSeconds = Number.isFinite(s.started_at) && Number.isFinite(s.finished_at) ? s.finished_at - s.started_at : null;
  return { status: s.status, durationSeconds, warning: s.error ?? null };
}

function reportOf(db, sha, rowsByKey, top) {
  try {
    const model = buildReportModel(db, sha, { packageLimit: top });
    const deps = model.sections?.deps ?? null;
    if (!deps || deps.available === false) return { available: false, reason: deps?.reason ?? model.reason ?? null };
    const outdated = (deps.outdated?.packages ?? []).map((p) => ({
      package: p.package,
      version: p.version,
      latestVersion: p.latestVersion,
      majorBehind: p.majorBehind,
      isDirect: rowsByKey.get(keyOf(p))?.isDirect === true,
    }));
    let leadingDirect = 0;
    while (leadingDirect < outdated.length && outdated[leadingDirect].isDirect) leadingDirect++;
    return {
      available: true,
      notChecked: deps.notChecked ?? 0,
      registryNotChecked: deps.registryNotChecked ?? 0,
      outdatedCount: deps.outdated?.count ?? 0,
      checkSentence: dependencyCheckText(deps),
      outdated,
      leadingDirect,
    };
  } catch (err) {
    return { available: false, reason: `report model failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/**
 * The dependency check figures of one commit.
 *
 * @param {import('better-sqlite3').Database} db  an insight.db (open it read-only)
 * @param {{commitSha?: string|null, top?: number}} [opts]
 */
export function dependencyBaseline(db, { commitSha = null, top = DEFAULT_TOP } = {}) {
  const sha = commitSha ?? latestCommit(db);
  const rows = getDependencies(db, sha, { limit: 1_000_000 }).rows;
  const rowsByKey = new Map(rows.map((r) => [keyOf(r), r]));
  const direct = rows.filter((r) => r.isDirect);
  const registryUnchecked = (r) => r.registryStatus !== 'checked';
  const sub = db.prepare("SELECT score, detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'dependencies'").get(sha);
  return {
    commitSha: sha,
    stage: stageOf(db, sha),
    packages: {
      total: rows.length,
      direct: direct.length,
      advisoryNotChecked: rows.filter((r) => r.checkStatus !== 'checked').length,
      registryNotChecked: rows.filter(registryUnchecked).length,
    },
    direct: {
      total: direct.length,
      registryChecked: direct.filter((r) => !registryUnchecked(r)).length,
      registryNotChecked: direct.filter(registryUnchecked).map((r) => `${r.package}@${r.version}`),
    },
    score: sub ? { score: sub.score, ...JSON.parse(sub.detail ?? '{}') } : null,
    report: reportOf(db, sha, rowsByKey, top),
  };
}

/** The figures as plain text. */
export function formatDependencyBaseline(r) {
  const lines = [`commit: ${r.commitSha}`];
  lines.push(r.stage ? `deps_secrets: ${r.stage.status} in ${r.stage.durationSeconds} s${r.stage.warning ? ` (${r.stage.warning})` : ''}` : 'deps_secrets: -');
  const p = r.packages;
  lines.push(`package versions: ${p.total} (${p.direct} direct); not checked for advisories: ${p.advisoryNotChecked}; not checked against the registry: ${p.registryNotChecked}`);
  lines.push(`direct dependencies registry-checked: ${r.direct.registryChecked} of ${r.direct.total}`);
  if (r.direct.registryNotChecked.length) lines.push(`  not registry-checked: ${r.direct.registryNotChecked.join(', ')}`);
  if (r.score) {
    lines.push(`dependencies sub-score: ${r.score.score}`);
    for (const k of ['packages', 'checked', 'not_checked', 'registry_not_checked', 'registry_not_checked_direct']) if (k in r.score) lines.push(`  ${k}: ${r.score[k]}`);
  } else lines.push('dependencies sub-score: -');
  if (r.report.available) {
    lines.push(`report: ${r.report.outdatedCount} outdated; ${r.report.checkSentence}`);
    lines.push(`report outdated rows (first ${r.report.outdated.length}, ${r.report.leadingDirect} leading direct):`);
    for (const o of r.report.outdated) lines.push(`  ${o.package} ${o.version} -> ${o.latestVersion} (${o.majorBehind} majors behind, ${o.isDirect ? 'direct' : 'transitive'})`);
  } else lines.push(`report: not available (${r.report.reason ?? '-'})`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { file: null, commitSha: null, top: DEFAULT_TOP, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--commit') args.commitSha = argv[++i];
    else if (a === '--top') args.top = Number(argv[++i]);
    else if (a === '--json') args.json = true;
    else args.file = a;
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error('usage: node scripts/dependency-baseline.mjs <insight.db> [--commit <sha>] [--top <n>] [--json]');
    process.exit(2);
  }
  const db = new Database(args.file, { readonly: true, fileMustExist: true });
  try {
    const report = dependencyBaseline(db, args);
    console.log(args.json ? JSON.stringify(report, null, 2) : formatDependencyBaseline(report));
  } finally {
    db.close();
  }
}
