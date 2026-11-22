// The run_sql query host (TOOLS-003, epic 36 §3.3, NFR-069): a child process
// that runs one checked statement at a time on the tools' read-only
// connection, so a slow query can be stopped by killing the process.
//
// It is forked by queryHostClient.js (as plain Node, or Electron with
// ELECTRON_RUN_AS_NODE=1) and speaks over process.send:
//   request  { id, dbPath, sql, params, limit, cellMax }
//   reply    { id, ok: true, columns, rows, total, cellsCut }
//          | { id, ok: false, code: 'rejected' | 'failed', message }
//
// The file is opened with openToolsDbFile (readonly, fileMustExist,
// query_only). The statement is prepared again here and must be
// reader + readonly, whatever the parent checked. Rows are shaped by
// sqlResult.js before they leave: masked columns, the shared secret rules,
// the secrets metric_secret_finding points at (whole, in any case, or any 8
// characters of one), and the cell cut.
import { openToolsDbFile } from './toolsDb.js';
import { shapeCell, uniqueNames, secretsOnLine, createSecretMasker, CELL_MAX_CHARS } from './sqlResult.js';

const connections = new Map();
const maskers = new Map();
const NEWLINE = '\n';
const TRAILING_CR = /\r$/;

function connection(dbPath) {
  let db = connections.get(dbPath);
  if (!db || !db.open) {
    db = openToolsDbFile(dbPath);
    connections.set(dbPath, db);
    maskers.delete(dbPath);
  }
  return db;
}

/** The masker for the secrets the database's findings point at, rebuilt when the findings change. */
function secretMasker(db, dbPath) {
  const stamp = db.prepare('SELECT count(*) AS n, coalesce(max(rowid), 0) AS m FROM metric_secret_finding').get();
  const key = `${stamp.n}:${stamp.m}`;
  const cached = maskers.get(dbPath);
  if (cached?.key === key) return cached.masker;
  const secrets = [];
  const findings = db.prepare(
    `SELECT f.line, f.masked_preview AS preview, c.content
       FROM metric_secret_finding f
       JOIN raw_tree_entry t ON t.commit_sha = f.commit_sha AND t.path = f.path
       JOIN raw_blob_content c ON c.blob_sha = t.blob_sha`,
  );
  for (const f of findings.iterate()) {
    const text = f.content.split(NEWLINE)[f.line - 1];
    if (text === undefined) continue;
    for (const secret of secretsOnLine(text.replace(TRAILING_CR, ''), f.preview)) secrets.push({ secret, preview: f.preview });
  }
  const masker = createSecretMasker(secrets);
  maskers.set(dbPath, { key, masker });
  return masker;
}

/**
 * Runs one request. Exported for the unit tests; the process entry below
 * calls it for every message.
 */
export function runQuery({ dbPath, sql, params = {}, limit = 100, cellMax = CELL_MAX_CHARS }) {
  const db = connection(dbPath);
  const stmt = db.prepare(sql);
  if (stmt.reader !== true || stmt.readonly !== true) {
    return { ok: false, code: 'rejected', message: 'run_sql runs read-only statements only' };
  }
  const secrets = secretMasker(db, dbPath);
  const meta = stmt.columns();
  const columns = uniqueNames(meta.map((c) => c.name));
  stmt.raw(true);
  const rows = [];
  let total = 0;
  let cellsCut = 0;
  for (const raw of stmt.iterate(params)) {
    total += 1;
    if (rows.length >= limit) continue;
    const row = {};
    for (let k = 0; k < columns.length; k += 1) {
      const { value, cut } = shapeCell(raw[k], meta[k], cellMax, secrets);
      if (cut) cellsCut += 1;
      row[columns[k]] = value;
    }
    rows.push(row);
  }
  return { ok: true, columns, rows, total, cellsCut };
}

function serve(message) {
  const { id } = message ?? {};
  try {
    process.send({ id, ...runQuery(message) });
  } catch (err) {
    process.send({ id, ok: false, code: 'failed', message: err?.message ?? String(err) });
  }
}

if (typeof process.send === 'function' && process.env.INSIGHT_QUERY_HOST === '1') {
  process.on('message', serve);
  process.on('disconnect', () => process.exit(0));
}
