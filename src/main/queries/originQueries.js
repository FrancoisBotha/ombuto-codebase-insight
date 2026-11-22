// Read-only query behind the screens' origin notes (epic 32 §3 "Origin note",
// §8, FR-189, PIPE-006). A switched-off stage keeps its last results, so a
// screen may show results older than the open commit. The notes read
// pipeline_run.stage_switches of the open commit's run; this module adds the
// commit date of each origin (fromCommit) for "· 2 days ago", and, while
// Embed code was off, how many of the commit's files the semantic index
// covers. Never writes.
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{7,64}$/i.test(v);

/** pipeline_run.stage_switches as an object; {} (all ran) for old runs or bad JSON. */
function parseSwitches(text) {
  if (typeof text !== 'string') return {};
  try {
    const parsed = JSON.parse(text);
    return isPlainObject(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * How many of a commit's files the semantic index covers: files that Embed
 * code would chunk (text, not generated; the rule of
 * src/worker/embed/chunker.js loadChunkSources) whose blob has
 * raw_code_chunk rows, for `modelId` when given (any model otherwise).
 * `pct` is rounded down, so it is 100 only when every file is covered.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{modelId?: string|null}} [options]
 * @returns {{covered: number, total: number, pct: number} | null}  null when the commit has no such files
 */
export function getEmbedCoverage(db, commitSha, { modelId = null } = {}) {
  if (typeof commitSha !== 'string' || commitSha === '') return null;
  const model = typeof modelId === 'string' && modelId !== '' ? modelId : null;
  const rows = db
    .prepare(
      `SELECT t.path,
              EXISTS (SELECT 1 FROM raw_code_chunk k
                      WHERE k.blob_sha = t.blob_sha AND (@model IS NULL OR k.model_id = @model)) AS covered
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
       WHERE t.commit_sha = @commitSha AND b.is_binary = 0 AND b.is_generated = 0`,
    )
    .all({ commitSha, model });
  let total = 0;
  let covered = 0;
  for (const r of rows) {
    if (isGeneratedPath(r.path)) continue;
    total++;
    if (r.covered) covered++;
  }
  if (total === 0) return null;
  return { covered, total, pct: Math.floor((covered * 100) / total) };
}

/**
 * The origin facts for the open commit: its latest finished run (the latest
 * run of any status when none has finished) with stage_switches, the commit
 * time (seconds) of each `fromCommit` the switches name, when known, and the
 * embedding coverage while Embed code was off (null otherwise).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{modelId?: string|null}} [options]  the ready embedding model, for the coverage
 * @returns {{runId: number, commitSha: string, stageSwitches: Record<string, {state: string, fromCommit: string|null}>,
 *            commits: Record<string, number>, embedCoverage: {covered: number, total: number, pct: number}|null} | null}
 */
export function getRunOrigin(db, commitSha, { modelId = null } = {}) {
  if (typeof commitSha !== 'string' || commitSha === '') return null;
  const run = db
    .prepare(
      `SELECT id, commit_sha, stage_switches FROM pipeline_run
       WHERE commit_sha = ?
       ORDER BY (status IN ('done', 'failed')) DESC, id DESC LIMIT 1`,
    )
    .get(commitSha);
  if (!run) return null;
  const stageSwitches = parseSwitches(run.stage_switches);

  const commits = {};
  const commitTime = db.prepare(
    `SELECT COALESCE((SELECT committed_at FROM raw_commit WHERE sha = @sha),
                     (SELECT committed_at FROM raw_snapshot WHERE commit_sha = @sha)) AS at`,
  );
  for (const entry of Object.values(stageSwitches)) {
    const sha = isPlainObject(entry) ? entry.fromCommit : null;
    if (!isSha(sha) || sha in commits) continue;
    const at = commitTime.get({ sha })?.at;
    if (Number.isFinite(at)) commits[sha] = at;
  }

  const embedOff = isPlainObject(stageSwitches.embed_code) && stageSwitches.embed_code.state === 'off';
  return {
    runId: run.id,
    commitSha: run.commit_sha,
    stageSwitches,
    commits,
    embedCoverage: embedOff ? getEmbedCoverage(db, commitSha, { modelId }) : null,
  };
}
