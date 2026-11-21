// Storing code map runs in ai_code_map and reading them back (epic 26 §3,
// §7, FR-164, FR-166).
//
// - storeCodemapRun: parses the CLI output (./codemapValidate.js), checks the
//   schema, validates the map against the analysed commit and writes one row
//   with the validated map_json (the map plus its computed object), map_html
//   (null when missing or over CODEMAP_MAX_HTML_BYTES, noted in validation),
//   the app-computed lock (./fingerprints.js buildLock), validation_json,
//   dropped_count, duration, mode and guard_log_id. A parse or schema failure
//   writes a failed row with the error and the raw output (raw_output is kept
//   only for failed runs).
// - getLatestCodeMaps: the latest ok row plus the latest failed run when it is
//   newer.
// - getCodeMapById: one stored row, for the Map frame document (CMAP-005).
// - codemapWindowData: what CMAP-005 injects as window.CODEMAP.
// - An update run also records its stale modules and affected flows in
//   validation_json.update, for the Report tab (CMAP-005).
import { buildLock } from './fingerprints.js';
import { parseCodemapOutput, checkCodemapSchema, validateCodemap, CODEMAP_MAX_HTML_BYTES } from './codemapValidate.js';

const parse = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** created_at is unix seconds, as guard_log. */
const seconds = (ms) => Math.floor(ms / 1000);

function insertRow(db, row) {
  return Number(
    db
      .prepare(
        `INSERT INTO ai_code_map (commit_sha, mode, provider, model, created_at, duration_ms, worktree_dirty, status,
           map_json, map_html, lock_json, validation_json, dropped_count, raw_output, guard_log_id)
         VALUES (@commitSha, @mode, @provider, @model, @createdAt, @durationMs, @worktreeDirty, @status,
           @mapJson, @mapHtml, @lockJson, @validationJson, @droppedCount, @rawOutput, @guardLogId)`,
      )
      .run(row).lastInsertRowid,
  );
}

/**
 * Validates and stores one finished run.
 *
 * @param {import('better-sqlite3').Database} db  a writable connection to the repo's insight.db
 * @param {{commitSha: string, mode: 'full'|'update', provider: string, model?: string, worktreeDirty?: boolean,
 *   guardLogId?: number|null, excluded?: string[], durationMs?: number, rawOutput: string}} output
 * @param {{now?: () => number}} [options]
 * @returns {{ok: true, id: number, status: 'ok', droppedCount: number, htmlStored: boolean}
 *   | {ok: false, id: number, status: 'failed', code: 'parse_failed'|'schema_failed', message: string}}
 */
export function storeCodemapRun(db, output, { now = () => Date.now() } = {}) {
  const at = now();
  const raw = String(output.rawOutput ?? '');
  const excluded = Array.isArray(output.excluded) ? output.excluded : [];
  const lock = buildLock(db, output.commitSha, { excluded, worktree_dirty: output.worktreeDirty === true, generated_at: at });
  const base = {
    commitSha: output.commitSha,
    mode: output.mode === 'update' ? 'update' : 'full',
    provider: String(output.provider ?? ''),
    model: String(output.model ?? output.provider ?? ''),
    createdAt: seconds(at),
    durationMs: Math.max(0, Math.round(Number(output.durationMs) || 0)),
    worktreeDirty: output.worktreeDirty === true ? 1 : 0,
    lockJson: JSON.stringify(lock),
    guardLogId: Number.isInteger(output.guardLogId) ? output.guardLogId : null,
  };
  const failed = (code, message, extra = {}) => {
    const id = insertRow(db, {
      ...base,
      status: 'failed',
      mapJson: '{}',
      mapHtml: null,
      validationJson: JSON.stringify({ status: 'failed', code, error: message, ...extra }),
      droppedCount: 0,
      rawOutput: raw,
    });
    return { ok: false, id, status: 'failed', code, message };
  };

  const parsed = parseCodemapOutput(raw);
  if (!parsed.ok) return failed('parse_failed', parsed.error);
  const schemaErrors = checkCodemapSchema(parsed.json);
  if (schemaErrors.length > 0) {
    const shown = schemaErrors.slice(0, 5).join('; ');
    return failed('schema_failed', `The map JSON does not match the schema: ${shown}${schemaErrors.length > 5 ? ` (and ${schemaErrors.length - 5} more)` : ''}`, { schemaErrors });
  }

  const result = validateCodemap(db, parsed.json, { commitSha: output.commitSha, excluded });
  let html = parsed.html;
  let htmlNote;
  if (html === null) htmlNote = { stored: false, reason: `${parsed.htmlNote} The Map tab cannot show it.` };
  else {
    const bytes = Buffer.byteLength(html, 'utf8');
    if (bytes > CODEMAP_MAX_HTML_BYTES) {
      htmlNote = { stored: false, bytes, reason: `The HTML is ${(bytes / 1024 / 1024).toFixed(1)} MB, over the 2 MB limit, so it was not stored.` };
      html = null;
    } else htmlNote = { stored: true, bytes };
  }
  const validation = { status: 'ok', ...result.validation, html: htmlNote };
  if (base.mode === 'update') validation.update = updateDetails(output);
  const id = insertRow(db, {
    ...base,
    status: 'ok',
    mapJson: JSON.stringify({ ...result.map, computed: result.computed }),
    mapHtml: html,
    validationJson: JSON.stringify(validation),
    droppedCount: result.droppedCount,
    rawOutput: null,
  });
  return { ok: true, id, status: 'ok', droppedCount: result.droppedCount, htmlStored: html !== null };
}

/** The stale modules and affected flows an update run was given (epic 26 FR-166), as plain data. */
function updateDetails(output) {
  const list = (v) => (Array.isArray(v) ? v.map(String) : []);
  const s = output.stale ?? {};
  const flows = Array.isArray(output.affectedFlows) ? output.affectedFlows : [];
  return {
    stale: { changed: list(s.changed), added: list(s.added), removed: list(s.removed) },
    affectedFlows: flows.map((f) => ({ id: String(f?.id ?? ''), name: String(f?.name ?? ''), entryPoint: String(f?.entryPoint ?? ''), files: list(f?.files) })),
  };
}

function rowView(r) {
  if (!r) return null;
  return {
    id: r.id,
    commitSha: r.commit_sha,
    mode: r.mode,
    provider: r.provider,
    model: r.model,
    createdAt: r.created_at,
    durationMs: r.duration_ms,
    worktreeDirty: r.worktree_dirty === 1,
    status: r.status,
    map: parse(r.map_json),
    html: r.map_html ?? null,
    lock: parse(r.lock_json),
    validation: parse(r.validation_json),
    droppedCount: r.dropped_count,
    rawOutput: r.status === 'failed' ? r.raw_output ?? null : null,
    guardLogId: r.guard_log_id ?? null,
  };
}

/**
 * @param {import('better-sqlite3').Database} db
 * @returns {{map: object|null, failed: object|null}}  failed only when newer than the ok row
 */
export function getLatestCodeMaps(db) {
  const latest = (status) =>
    db.prepare('SELECT * FROM ai_code_map WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT 1').get(status) ?? null;
  const ok = latest('ok');
  const failed = latest('failed');
  const newer = failed && (!ok || failed.created_at > ok.created_at || (failed.created_at === ok.created_at && failed.id > ok.id));
  return { map: rowView(ok), failed: newer ? rowView(failed) : null };
}

/**
 * One stored row by id, or null (the Map frame document, CMAP-005).
 * @param {import('better-sqlite3').Database} db
 * @param {number} id
 */
export function getCodeMapById(db, id) {
  if (!Number.isInteger(id) || id < 0) return null;
  return rowView(db.prepare('SELECT * FROM ai_code_map WHERE id = ?').get(id) ?? null);
}

/**
 * The window.CODEMAP object of a stored map (CMAP-005): the validated map
 * with its computed object (per-node reach, chokepoints and tested share,
 * per-edge evidence and graph status, per-flow anchor and step statuses).
 *
 * @param {{map: object|null}|null} row  a getLatestCodeMaps row
 * @returns {object|null}
 */
export function codemapWindowData(row) {
  const map = row?.map;
  if (!map || typeof map !== 'object' || !Array.isArray(map.nodes)) return null;
  return { ...map, computed: map.computed ?? { nodes: {}, edges: [], flows: {} } };
}
