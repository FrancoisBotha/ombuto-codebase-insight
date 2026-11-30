// Stage switches in a run (epic 32 §3, §7, FR-189, NFR-063; PIPE-004): the
// pipeline_run.stage_switches record and the carry-forward of commit-keyed
// results for a switched-off stage.
//
// - planStageSwitches() turns the resolved switches (resolveSwitches in
//   src/shared/pipeline/stageSwitches.js) into `{[id]: {state, fromCommit}}`.
//   `ran` and `off_global` have fromCommit null. `off` has fromCommit = the
//   newest commit whose results the repo still has (the origin), or null
//   when the stage has never run for this repo.
// - carryForward() runs once per run, before Load reporting. For each switch
//   that is `off` and lists `carryForward` tables, it copies the rows
//   unchanged from the newest commit that ran the stage (or that already
//   carried them) to the run's commit, and records `carried` with the
//   origin commit. It never deletes anything.
//   - If the run's own commit already has the results (an earlier run here
//     ran or carried the stage), nothing is copied: off never replaces data.
//   - Rows that no longer fit the new commit are dropped, not carried: a
//     secret finding whose file is gone, a dependency whose lockfile is gone
//     (and the advisories of dependencies not carried), a module summary
//     whose module is gone (metric_module, which Transform has written by
//     then).
//   - If the stage has never run for this repo, nothing is carried and the
//     switch stays `off` with fromCommit null.
//
// The origin of a switch comes from earlier pipeline_run rows whose snapshot
// still exists, the run's own commit first, then newest first:
//   - `ran` (or an old run's '{}', meaning all ran) counts only when the
//     stage's pipeline_stage row is `done`; the source and origin are that
//     run's commit.
//   - `carried`: the source is that run's commit (which holds the copies),
//     the origin its fromCommit.
//   - `off` and `off_global` are passed over.
import { STAGE_SWITCHES, SWITCH_STATE } from '../shared/pipeline/stageSwitches.js';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{7,64}$/i.test(v);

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
 * The newest results the repo has for a switch: `{ source, origin }` commit shas, or null.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{id: string, stage: string}} sw  a STAGE_SWITCHES entry
 * @param {{runId: number, commitSha: string}} run  the current run (excluded)
 */
export function findSwitchSource(db, sw, { runId, commitSha }) {
  const rows = db
    .prepare(
      `SELECT r.id, r.commit_sha, r.stage_switches, s.status AS stage_status
       FROM pipeline_run r
       JOIN raw_snapshot n ON n.commit_sha = r.commit_sha
       LEFT JOIN pipeline_stage s ON s.run_id = r.id AND s.stage = ?
       WHERE r.id <> ?
       ORDER BY (r.commit_sha = ?) DESC, r.id DESC`,
    )
    .all(sw.stage, runId, commitSha);
  for (const row of rows) {
    const entry = parseSwitches(row.stage_switches)[sw.id];
    const state = isPlainObject(entry) ? entry.state : SWITCH_STATE.RAN; // '{}' = an old run: all ran
    if (state === SWITCH_STATE.RAN) {
      if (row.stage_status === 'done') return { source: row.commit_sha, origin: row.commit_sha };
    } else if (state === SWITCH_STATE.CARRIED && isSha(entry.fromCommit)) {
      return { source: row.commit_sha, origin: entry.fromCommit };
    }
  }
  return null;
}

/**
 * The stage_switches record a run starts with.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {Record<string, {state: string}>} resolved  from resolveSwitches()
 * @param {{runId: number, commitSha: string}} run
 * @returns {Record<string, {state: string, fromCommit: string|null}>}
 */
export function planStageSwitches(db, resolved, run) {
  const out = {};
  for (const sw of STAGE_SWITCHES) {
    const state = resolved[sw.id]?.state ?? SWITCH_STATE.RAN;
    if (state !== SWITCH_STATE.OFF) {
      out[sw.id] = { state, fromCommit: null };
      continue;
    }
    const found = findSwitchSource(db, sw, run);
    // Results already at this commit but from elsewhere were carried here before.
    const carriedHere = found !== null && found.source === run.commitSha && found.origin !== run.commitSha;
    out[sw.id] = { state: carriedHere ? SWITCH_STATE.CARRIED : SWITCH_STATE.OFF, fromCommit: found?.origin ?? null };
  }
  return out;
}

/** Copy filters: only rows that still fit the new commit (@to) are carried. */
const KEEP_IF = Object.freeze({
  metric_dependency: 'lockfile_path IN (SELECT path FROM raw_tree_entry WHERE commit_sha = @to)',
  metric_dependency_advisory: `EXISTS (SELECT 1 FROM metric_dependency d WHERE d.commit_sha = @to
    AND d.ecosystem = src.ecosystem AND d.package = src.package AND d.version = src.version)`,
  metric_dependency_skipped_lockfile: 'lockfile_path IN (SELECT path FROM raw_tree_entry WHERE commit_sha = @to)',
  metric_secret_finding: 'path IN (SELECT path FROM raw_tree_entry WHERE commit_sha = @to)',
  ai_module_summary: 'module_path IN (SELECT module_path FROM metric_module WHERE commit_sha = @to)',
});

function copyRows(db, table, from, to) {
  // Every column but commit_sha and a surrogate INTEGER PRIMARY KEY (`id`).
  const cols = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .filter((c) => c.name !== 'commit_sha' && !(c.pk === 1 && c.name === 'id'))
    .map((c) => c.name);
  const list = cols.join(', ');
  const keep = KEEP_IF[table] ? ` AND ${KEEP_IF[table]}` : '';
  const sql = `INSERT OR IGNORE INTO ${table} (commit_sha, ${list})
    SELECT @to, ${cols.map((c) => `src.${c}`).join(', ')} FROM ${table} src WHERE src.commit_sha = @from${keep}`;
  return db.prepare(sql).run({ from, to }).changes;
}

/**
 * Carries commit-keyed results of switched-off stages forward to `commitSha`.
 * Mutates and returns `switches` (states become `carried` where copied).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {Record<string, {state: string, fromCommit: string|null}>} switches  from planStageSwitches()
 * @param {{runId: number, commitSha: string}} run
 * @returns {{switches: object, copied: Record<string, number>, durationMs: number}}
 */
export function carryForward(db, switches, run) {
  const started = performance.now();
  const copied = {};
  db.transaction(() => {
    for (const sw of STAGE_SWITCHES) {
      if (sw.carryForward.length === 0 || switches[sw.id]?.state !== SWITCH_STATE.OFF) continue;
      const found = findSwitchSource(db, sw, run);
      if (found === null || found.source === run.commitSha) continue;
      for (const table of sw.carryForward) {
        copied[table] = (copied[table] ?? 0) + copyRows(db, table, found.source, run.commitSha);
      }
      switches[sw.id] = { state: SWITCH_STATE.CARRIED, fromCommit: found.origin };
    }
  })();
  return { switches, copied, durationMs: Math.round((performance.now() - started) * 10) / 10 };
}
