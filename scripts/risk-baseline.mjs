// Key Risks baseline of a stored insight.db (KRISK-005, epic 45 closeout).
//
//   node scripts/risk-baseline.mjs <insight.db> [--commit <sha>] [--untested-hotspot <path>] [--no-secret] [--json]
//
// Prints, for one commit (default: the latest pipeline_run with status
// 'done', else the most recently analysed snapshot), the ranked report_risk
// rows (the Overview's Key Risks list), the rows per category, and the epic 45
// checks: no risk points at a .cmap file, a README.md or a path isTestPath
// accepts; no category has more than RISK_CATEGORY_CAP rows; the list has a
// dependency risk, a secret risk (unless --no-secret) and, with
// --untested-hotspot, the untested-hotspot risk for that path. The database
// is opened read-only; the script never writes. The epic 45 closeout compares
// its before / after runs.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { isTestPath } from '../src/worker/transform/fileMetrics.js';
import { RISK_CATEGORY_CAP } from '../src/worker/stages/loadReporting.js';

/** The commit to report: the latest done run's, else the latest analysed snapshot's, or null. */
function latestCommit(db) {
  const run = db.prepare("SELECT commit_sha FROM pipeline_run WHERE status = 'done' ORDER BY id DESC LIMIT 1").get();
  if (run) return run.commit_sha;
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, committed_at DESC LIMIT 1').get()?.commit_sha ?? null;
}

/** True for a .cmap file, a README.md or a path isTestPath accepts (the epic 45 audit's noise). */
export function isNoiseTarget(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return false;
  const base = filePath.split('/').pop();
  return base.toLowerCase().endsWith('.cmap') || base.toLowerCase() === 'readme.md' || isTestPath(filePath);
}

/**
 * The file a risk points at, or null: a file target's path, a security
 * finding's path (target `path:start-end`), or a secret's path (the target is
 * a row id; the title ends in `path:line`).
 */
function targetPath(risk) {
  if (risk.targetKind === 'file') return risk.targetRef;
  if (risk.targetKind === 'security_finding') return risk.targetRef.replace(/:\d+-\d+$/, '');
  if (risk.targetKind === 'secret') return risk.title.match(/: (\S+):\d+$/)?.[1] ?? null;
  return null;
}

/**
 * The epic 45 checks on a ranked risk list.
 *
 * @param {{category: string, title: string, targetKind: string, targetRef: string}[]} risks
 * @param {{untestedHotspot?: string|null, requireSecret?: boolean, categoryCap?: number}} [opts]
 */
export function checkKeyRisks(risks, { untestedHotspot = null, requireSecret = true, categoryCap = RISK_CATEGORY_CAP } = {}) {
  const noiseTargets = risks.map(targetPath).filter((p) => p !== null && isNoiseTarget(p));
  const counts = new Map();
  for (const r of risks) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
  const overCap = [...counts].filter(([, n]) => n > categoryCap).map(([category, count]) => ({ category, count }));
  const hasDependency = risks.some((r) => r.category === 'dependency');
  const hasSecret = risks.some((r) => r.category === 'secret');
  const hasUntestedHotspot =
    untestedHotspot !== null && risks.some((r) => r.targetRef === untestedHotspot && r.title.startsWith('Untested hotspot: '));
  const pass =
    noiseTargets.length === 0 &&
    overCap.length === 0 &&
    hasDependency &&
    (hasSecret || !requireSecret) &&
    (hasUntestedHotspot || untestedHotspot === null);
  return { pass, noiseTargets, overCap, hasDependency, hasSecret, hasUntestedHotspot };
}

/**
 * The Key Risks of one commit and the epic 45 checks on them.
 *
 * @param {import('better-sqlite3').Database} db  an insight.db (open it read-only)
 * @param {{commitSha?: string|null, untestedHotspot?: string|null, requireSecret?: boolean}} [opts]
 */
export function riskBaseline(db, { commitSha = null, untestedHotspot = null, requireSecret = true } = {}) {
  const sha = commitSha ?? latestCommit(db);
  const risks = db
    .prepare(
      `SELECT rank, category, severity, title, target_kind AS targetKind, target_ref AS targetRef
         FROM report_risk WHERE commit_sha = ? ORDER BY rank`,
    )
    .all(sha);
  const categoryCounts = {};
  for (const r of risks) categoryCounts[r.category] = (categoryCounts[r.category] ?? 0) + 1;
  return { commitSha: sha, risks, categoryCounts, checks: checkKeyRisks(risks, { untestedHotspot, requireSecret }) };
}

/** The report as plain text. */
export function formatRiskBaseline(r) {
  const lines = [`commit: ${r.commitSha}`, `key risks: ${r.risks.length}`];
  for (const x of r.risks) lines.push(`  ${x.rank}. [${x.severity}] ${x.category}  ${x.title}`);
  lines.push(`per category: ${Object.entries(r.categoryCounts).map(([k, n]) => `${k} ${n}`).join(', ') || '-'}`);
  const c = r.checks;
  lines.push(`noise targets (.cmap / README.md / test path): ${c.noiseTargets.join(', ') || 'none'}`);
  lines.push(`categories over the cap: ${c.overCap.map((o) => `${o.category} ${o.count}`).join(', ') || 'none'}`);
  lines.push(`dependency risk: ${c.hasDependency ? 'yes' : 'no'}; secret risk: ${c.hasSecret ? 'yes' : 'no'}; untested hotspot: ${c.hasUntestedHotspot ? 'yes' : 'no'}`);
  lines.push(`checks: ${c.pass ? 'pass' : 'FAIL'}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const args = { file: null, commitSha: null, untestedHotspot: null, requireSecret: true, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--commit') args.commitSha = argv[++i];
    else if (a === '--untested-hotspot') args.untestedHotspot = argv[++i];
    else if (a === '--no-secret') args.requireSecret = false;
    else if (a === '--json') args.json = true;
    else args.file = a;
  }
  return args;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  if (!args.file) {
    console.error('usage: node scripts/risk-baseline.mjs <insight.db> [--commit <sha>] [--untested-hotspot <path>] [--no-secret] [--json]');
    process.exit(2);
  }
  const db = new Database(args.file, { readonly: true, fileMustExist: true });
  try {
    const report = riskBaseline(db, args);
    console.log(args.json ? JSON.stringify(report, null, 2) : formatRiskBaseline(report));
  } finally {
    db.close();
  }
}
