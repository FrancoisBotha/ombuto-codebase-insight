// Read-only flow reach queries (FLOW-004, epic 27 FR-168 / FR-169, NFR-055)
// over metric_entry_point, metric_flow_entry_file, metric_flow_file,
// metric_entry_point_cap and metric_entry_point_user (written by Transform:
// src/worker/transform/entryPoints.js and flowReach.js). Scoped to one commit.
// Nothing writes. Every answer is a plain object for IPC.
//
// - Production and test entry points are kept apart everywhere: totals,
//   groups and lists. Tests answer "is this exercised?", not "what depends on
//   this?".
// - NFR-055: weak (name_only only) reach is reported as strong: false and in
//   reachProdWeak, never folded into reachProd; import-level reach keeps its
//   level and the file's approximate flag.
// - A chokepoint mark follows the FLOW-003 rule (CHOKEPOINT_SHARE, next to the
//   transform): the file is not the entry file, is strongly reached, and
//   dominates at least that share of the entry point's other strongly reached
//   files.
// - Without flow data (Transform not run, or an unknown path / commit) every
//   query answers zero counts and empty lists, never an error.
import { CHOKEPOINT_SHARE } from '../../worker/transform/flowReach.js';

/**
 * Entry point kinds in display order (epic 27 §6): HTTP routes, CLI commands,
 * mains, jobs and messages, IPC and events, public API, user; tests last.
 */
export const FLOW_KIND_ORDER = Object.freeze([
  'http_route',
  'cli_command',
  'main',
  'job',
  'message',
  'ipc',
  'event',
  'public_api',
  'user',
  'test',
]);

const TEST_KIND = 'test';
const KIND_RANK = new Map(FLOW_KIND_ORDER.map((k, i) => [k, i]));
const kindRank = (kind) => KIND_RANK.get(kind) ?? FLOW_KIND_ORDER.length;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Kind order, then path, line and entry id. */
const byKindThenLocation = (a, b) =>
  kindRank(a.kind) - kindRank(b.kind) || cmp(a.kind, b.kind) || cmp(a.path, b.path) || a.line - b.line || cmp(a.entryId, b.entryId);

/** by_kind JSON as an object of counts; {} when missing or malformed. */
function parseByKind(text) {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out = {};
    for (const [k, n] of Object.entries(v)) if (Number.isFinite(n)) out[k] = n;
    return out;
  } catch {
    return {};
  }
}

/** Production and test entry point counts of a commit. */
function entryTotals(db, commitSha) {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(kind <> ?), 0) AS prod, COALESCE(SUM(kind = ?), 0) AS test
       FROM metric_entry_point WHERE commit_sha = ?`,
    )
    .get(TEST_KIND, TEST_KIND, commitSha);
  return { totalProd: row.prod, totalTest: row.test };
}

function flowFileRow(r, totalProd) {
  return {
    path: r.path,
    reachProd: r.reach_prod,
    reachProdWeak: r.reach_prod_weak,
    reachTest: r.reach_test,
    totalProd,
    chokepointCount: r.chokepoint_count,
    byKind: parseByKind(r.by_kind),
    approximate: r.approximate === 1,
  };
}

/**
 * The file view's Flows panel (FR-168 / FR-169 / FR-170): the file's counts
 * and the entry points that reach it, production ones grouped by kind in
 * FLOW_KIND_ORDER, tests listed separately.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @returns {{commitSha: string, path: string, reachProd: number, reachProdWeak: number, reachTest: number,
 *   chokepointCount: number, byKind: Record<string, number>, approximate: boolean,
 *   totalProd: number, totalTest: number,
 *   groups: Array<{kind: string, entryPoints: FlowEntry[]}>, tests: FlowEntry[]}}
 *   FlowEntry: {entryId, kind, rule, label, path, line, symbolId, chokepoint: boolean,
 *   level: 'call'|'import', strong: boolean, dominatedFiles: number}; path / line are the
 *   entry point's handler location.
 */
export function getFlowReach(db, commitSha, filePath) {
  const { totalProd, totalTest } = entryTotals(db, commitSha);
  const file = db
    .prepare(
      `SELECT path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate
       FROM metric_flow_file WHERE commit_sha = ? AND path = ?`,
    )
    .get(commitSha, filePath);

  // `others` = the entry point's strongly reached files other than its entry
  // file, the base of the chokepoint share.
  const rows = db
    .prepare(
      `SELECT e.entry_id, e.kind, e.rule, e.label, e.path AS entry_path, e.line, e.symbol_id,
              f.level, f.strong, f.dominated_files,
              (SELECT COUNT(*) FROM metric_flow_entry_file o
                WHERE o.commit_sha = f.commit_sha AND o.entry_id = f.entry_id
                  AND o.strong = 1 AND o.path <> e.path) AS others
       FROM metric_flow_entry_file f
       JOIN metric_entry_point e ON e.commit_sha = f.commit_sha AND e.entry_id = f.entry_id
       WHERE f.commit_sha = ? AND f.path = ?`,
    )
    .all(commitSha, filePath);

  const entries = rows
    .map((r) => ({
      entryId: r.entry_id,
      kind: r.kind,
      rule: r.rule,
      label: r.label,
      path: r.entry_path,
      line: r.line,
      symbolId: r.symbol_id ?? null,
      chokepoint:
        r.strong === 1 && r.entry_path !== filePath && r.dominated_files > 0 && r.dominated_files >= CHOKEPOINT_SHARE * r.others,
      level: r.level,
      strong: r.strong === 1,
      dominatedFiles: r.dominated_files,
    }))
    .sort(byKindThenLocation);

  const groups = [];
  for (const e of entries) {
    if (e.kind === TEST_KIND) continue;
    const last = groups[groups.length - 1];
    if (last?.kind === e.kind) last.entryPoints.push(e);
    else groups.push({ kind: e.kind, entryPoints: [e] });
  }

  const counts = file
    ? flowFileRow(file, totalProd)
    : { reachProd: 0, reachProdWeak: 0, reachTest: 0, chokepointCount: 0, byKind: {}, approximate: false };

  return {
    commitSha,
    path: filePath,
    reachProd: counts.reachProd,
    reachProdWeak: counts.reachProdWeak,
    reachTest: counts.reachTest,
    chokepointCount: counts.chokepointCount,
    byKind: counts.byKind,
    approximate: counts.approximate,
    totalProd,
    totalTest,
    groups,
    tests: entries.filter((e) => e.kind === TEST_KIND),
  };
}

/**
 * Hotspots' Flow reach column (FR-170): per-file aggregates, production reach
 * descending then path. totalProd (the "of M") is given once and on each row.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{commitSha: string, totalProd: number, totalTest: number,
 *   files: Array<{path: string, reachProd: number, reachProdWeak: number, reachTest: number, totalProd: number,
 *     chokepointCount: number, byKind: Record<string, number>, approximate: boolean}>}}
 */
export function listFlowReach(db, commitSha) {
  const { totalProd, totalTest } = entryTotals(db, commitSha);
  const rows = db
    .prepare(
      `SELECT path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate
       FROM metric_flow_file WHERE commit_sha = ?
       ORDER BY reach_prod DESC, path`,
    )
    .all(commitSha);
  return { commitSha, totalProd, totalTest, files: rows.map((r) => flowFileRow(r, totalProd)) };
}

/**
 * Every entry point of the commit (FR-167), in FLOW_KIND_ORDER then location,
 * with counts, the public API cap state and the user entry points that did
 * not resolve.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{commitSha: string,
 *   counts: {total: number, prod: number, test: number, byKind: Record<string, number>},
 *   entryPoints: Array<{entryId, kind, rule, source, label, path, line, symbolId: number|null,
 *     reachFiles: number, level: 'call'|'import'|null}>,
 *   publicApiCap: {limit: number, candidates: number, kept: number, capped: boolean}|null,
 *   unresolvedUser: Array<{spec: string, position: number, status: string}>}}
 *   level is how the entry file itself was reached (null before flow reach ran);
 *   publicApiCap is null when the commit has no cap row.
 */
export function getEntryPoints(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT e.entry_id, e.kind, e.rule, e.source, e.label, e.path, e.line, e.symbol_id, e.reach_files, f.level
       FROM metric_entry_point e
       LEFT JOIN metric_flow_entry_file f
         ON f.commit_sha = e.commit_sha AND f.entry_id = e.entry_id AND f.path = e.path
       WHERE e.commit_sha = ?`,
    )
    .all(commitSha);

  const entryPoints = rows
    .map((r) => ({
      entryId: r.entry_id,
      kind: r.kind,
      rule: r.rule,
      source: r.source,
      label: r.label,
      path: r.path,
      line: r.line,
      symbolId: r.symbol_id ?? null,
      reachFiles: r.reach_files,
      level: r.level ?? null,
    }))
    .sort(byKindThenLocation);

  const byKind = {};
  for (const e of entryPoints) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
  const sortedByKind = Object.fromEntries(Object.keys(byKind).sort().map((k) => [k, byKind[k]]));
  const test = byKind[TEST_KIND] ?? 0;

  const cap = db
    .prepare(`SELECT cap_limit, candidates, kept FROM metric_entry_point_cap WHERE commit_sha = ? AND source = 'public_api'`)
    .get(commitSha);

  const unresolvedUser = db
    .prepare(
      `SELECT spec, position, status FROM metric_entry_point_user
       WHERE commit_sha = ? AND status <> 'resolved' ORDER BY position, spec`,
    )
    .all(commitSha)
    .map((r) => ({ spec: r.spec, position: r.position, status: r.status }));

  return {
    commitSha,
    counts: { total: entryPoints.length, prod: entryPoints.length - test, test, byKind: sortedByKind },
    entryPoints,
    publicApiCap: cap
      ? { limit: cap.cap_limit, candidates: cap.candidates, kept: cap.kept, capped: cap.candidates > cap.kept }
      : null,
    unresolvedUser,
  };
}
