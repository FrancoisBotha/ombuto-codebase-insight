// Update mode of a code map run (epic 26 §3, FR-166): the latest stored map,
// the files that changed since it, and the affected flows.
//
// - latestCodeMap: the newest ai_code_map row with status ok, parsed.
// - changedFiles: the paths whose blob differs between the previous map's
//   commit and the analysed one (added, modified or removed), when the
//   previous commit's tree is still in raw_tree_entry; otherwise every file of
//   the analysed commit under a changed or new module (the lock's
//   fingerprints say which). Excluded paths are left out.
// - selectAffectedFlows: the previous flows whose entry_point reaches a
//   changed file according to metric_flow_entry_file at the analysed commit
//   (the blast radius). Weak and import-level reach count: an update should
//   rather revisit a flow too many than miss one.
import { createPathMatcher, normalisePatterns } from '../../../shared/files/pathExclusions.js';

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/**
 * @param {import('better-sqlite3').Database} db
 * @returns {{id: number, commitSha: string, mode: string, createdAt: number, map: object|null, lock: object|null}|null}
 */
export function latestCodeMap(db) {
  const row = db
    .prepare(
      `SELECT id, commit_sha, mode, created_at, map_json, lock_json FROM ai_code_map
       WHERE status = 'ok' ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get();
  if (!row) return null;
  return { id: row.id, commitSha: row.commit_sha, mode: row.mode, createdAt: row.created_at, map: parse(row.map_json), lock: parse(row.lock_json) };
}

const underModule = (p, modules) => modules.some((m) => p === m || p.startsWith(`${m}/`));

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha  the analysed commit
 * @param {{previousCommit?: string|null, stale?: {changed?: string[], added?: string[]}|null, excluded?: string[]}} [options]
 * @returns {string[]} sorted paths
 */
export function changedFiles(db, commitSha, { previousCommit = null, stale = null, excluded = [] } = {}) {
  const isExcluded = createPathMatcher(normalisePatterns([...(excluded ?? []), '.ombutocode/']));
  let paths;
  const hasPrevious =
    typeof previousCommit === 'string' &&
    previousCommit !== commitSha &&
    db.prepare('SELECT 1 FROM raw_tree_entry WHERE commit_sha = ? LIMIT 1').get(previousCommit) !== undefined;
  if (hasPrevious) {
    paths = db
      .prepare(
        `SELECT c.path FROM raw_tree_entry c
           LEFT JOIN raw_tree_entry p ON p.commit_sha = @prev AND p.path = c.path
          WHERE c.commit_sha = @cur AND (p.blob_sha IS NULL OR p.blob_sha <> c.blob_sha)
         UNION
         SELECT p.path FROM raw_tree_entry p
           LEFT JOIN raw_tree_entry c ON c.commit_sha = @cur AND c.path = p.path
          WHERE p.commit_sha = @prev AND c.path IS NULL`,
      )
      .all({ prev: previousCommit, cur: commitSha })
      .map((r) => r.path);
  } else {
    const modules = [...(stale?.changed ?? []), ...(stale?.added ?? [])];
    if (modules.length === 0) return [];
    paths = db
      .prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ?')
      .all(commitSha)
      .map((r) => r.path)
      .filter((p) => underModule(p, modules));
  }
  return [...new Set(paths)].filter((p) => !isExcluded(p)).sort();
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha  the analysed commit
 * @param {{flows?: Array<{id?: string, name?: string, entry_point?: string}>}|null} previousMap
 * @param {string[]} changed  changed file paths
 * @returns {Array<{id: string, name: string, entryPoint: string, files: string[]}>} in the previous map's flow order
 */
export function selectAffectedFlows(db, commitSha, previousMap, changed) {
  const flows = Array.isArray(previousMap?.flows) ? previousMap.flows : [];
  const changedSet = new Set(Array.isArray(changed) ? changed : []);
  if (flows.length === 0 || changedSet.size === 0) return [];
  const reached = db.prepare('SELECT path FROM metric_flow_entry_file WHERE commit_sha = ? AND entry_id = ? ORDER BY path');
  const out = [];
  for (const flow of flows) {
    const entryPoint = typeof flow?.entry_point === 'string' ? flow.entry_point : '';
    if (entryPoint === '') continue;
    const files = reached
      .all(commitSha, entryPoint)
      .map((r) => r.path)
      .filter((p) => changedSet.has(p));
    if (files.length > 0) out.push({ id: String(flow.id ?? ''), name: String(flow.name ?? ''), entryPoint, files });
  }
  return out;
}
