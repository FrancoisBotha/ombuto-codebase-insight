// Shared plumbing for the diagram builders (CDIAG-007): the per-query context
// (analysed commit, its tree, the Epic 15 exclusions), scope matching and the
// stage-unlock rules (FR-119). Read-only.
//
// Exclusions (FR-119). Extract files never writes excluded paths to
// raw_tree_entry, and an exclusions change rebuilds the database, so the
// rows a builder reads are already filtered. Builders still check every path
// through ctx.isIncluded: it is in the analysed commit's tree and does not
// match the exclusion patterns applied by the run that analysed it
// (pipeline_run.exclusions). That keeps rows keyed by path (metric_* paths,
// co-change partners, import targets) from leaking an excluded file.
import { createPathMatcher } from '../../shared/files/pathExclusions.js';
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';

function parseJsonArray(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{db: import('better-sqlite3').Database, commitSha: string, branch: string|null,
 *            isIncluded: (path: string) => boolean, isGenerated: (path: string) => boolean,
 *            blobOf: (path: string) => string|undefined}}
 */
export function createDiagramContext(db, commitSha) {
  const tree = new Map(
    db
      .prepare('SELECT path, blob_sha FROM raw_tree_entry WHERE commit_sha = ?')
      .all(commitSha)
      .map((r) => [r.path, r.blob_sha]),
  );
  const run =
    db.prepare("SELECT exclusions FROM pipeline_run WHERE commit_sha = ? AND status = 'done' ORDER BY id DESC LIMIT 1").get(commitSha) ??
    db.prepare('SELECT exclusions FROM pipeline_run WHERE commit_sha = ? ORDER BY id DESC LIMIT 1').get(commitSha);
  const excluded = createPathMatcher(parseJsonArray(run?.exclusions ?? '[]'));
  const snapshot = db.prepare('SELECT branch FROM raw_snapshot WHERE commit_sha = ?').get(commitSha);
  return {
    db,
    commitSha,
    branch: snapshot?.branch ?? null,
    isIncluded: (path) => typeof path === 'string' && tree.has(path) && !excluded(path),
    isGenerated: (path) => isGeneratedPath(path),
    blobOf: (path) => tree.get(path),
  };
}

/** Whether `path` is inside a folder scope ('' = the whole repo). */
export function inFolder(path, folder) {
  return folder === '' || path === folder || path.startsWith(`${folder}/`);
}

// --- stage unlock (FR-119) -------------------------------------------------------

export const STAGE_LABELS = Object.freeze({
  extract_files: 'Extract files',
  extract_history: 'Extract history',
  transform: 'Transform structure & history',
  deps_secrets: 'Dependencies & secrets',
});

/** The stages each type reads from; the last is the one shown on the gallery group. */
export const TYPE_STAGES = Object.freeze({
  erd: ['transform'],
  class: ['transform'],
  infra: ['transform'],
  module_graph: ['transform'],
  import_neighbourhood: ['transform'],
  cochange: ['extract_history', 'transform'],
  package_tree: ['deps_secrets'],
  git_graph: ['extract_history'],
  test_map: ['transform'], // STAPI-005: metric_file.has_test and metric_import_edge
});

/**
 * Why a stage's data is not available for the commit, or null when a run
 * for the commit finished it. A stage of an older run stays usable while a
 * newer run is still on it.
 */
export function stageReason(db, commitSha, stage) {
  const label = STAGE_LABELS[stage] ?? stage;
  const finished = db
    .prepare(
      `SELECT s.status, s.error FROM pipeline_stage s JOIN pipeline_run r ON r.id = s.run_id
        WHERE r.commit_sha = ? AND s.stage = ? AND s.status IN ('done', 'skipped', 'failed')
        ORDER BY r.id DESC LIMIT 1`,
    )
    .get(commitSha, stage);
  if (finished?.status === 'done') return null;
  const latest = db
    .prepare(
      `SELECT s.status FROM pipeline_stage s JOIN pipeline_run r ON r.id = s.run_id
        WHERE r.commit_sha = ? AND s.stage = ? ORDER BY r.id DESC LIMIT 1`,
    )
    .get(commitSha, stage);
  if (latest && (latest.status === 'pending' || latest.status === 'running')) return `Waiting for ${label}`;
  if (finished?.status === 'failed') return finished.error ? `${label} failed: ${finished.error}` : `${label} failed`;
  if (finished?.status === 'skipped') return finished.error ? `${label} was skipped: ${finished.error}` : `${label} was skipped`;
  return 'Not analysed yet';
}

/** The first reason a type is unavailable, or null. */
export function typeReason(db, commitSha, type) {
  for (const stage of TYPE_STAGES[type]) {
    const reason = stageReason(db, commitSha, stage);
    if (reason) return reason;
  }
  return null;
}
