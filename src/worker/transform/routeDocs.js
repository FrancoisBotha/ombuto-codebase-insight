// OpenAPI operations matched to detected routes (STAPI-007, epic 20 FR-142).
// Reads raw_route (CALLG-004 / CALLG-005) and raw_openapi_file /
// raw_openapi_operation (src/worker/parse/openapi.js) for a commit and builds
// the metric_route_doc rows Transform writes.
//
// Matching rules:
//   - method: equal (upper case); a route registered for ALL (Express
//     `app.all`) matches an operation of any method.
//   - path: equal after normaliseRoutePath: a parameter segment written as
//     {id}, :id or <id> becomes one placeholder, whatever its name, type or
//     constraint ({id:int}, <int:id>, :id(\d+), :id?); doubled and trailing
//     slashes and letter case are ignored.
//   - prefixes: an operation's path is tried under each base path of its
//     file (OpenAPI 3 servers, Swagger 2 basePath) in order, then bare, so a
//     route whose prefix is mounted in another file (raw_route keeps such
//     paths relative) still matches. The first form that matches any route
//     wins.
// Rows: one per route of the commit, `documented` with the first operation
// that matches it (spec files in path order, then line) or `undocumented`;
// then one `declared_not_found` row per operation that matches no route, its
// path shown under its file's first base path. Nothing is written unless the
// commit has at least one parsed OpenAPI file: with no spec there is nothing
// to be documented against. Files under generated or vendored paths are left
// out on both sides (the caller passes isGeneratedPath).

/**
 * The comparison key of a route or OpenAPI path.
 *
 * @param {string} path
 * @returns {string}
 */
export function normaliseRoutePath(path) {
  const segments = String(path ?? '')
    .split('?')[0]
    .split('/')
    .filter((s) => s !== '')
    .map((s) => (s.startsWith(':') ? '{}' : s.replace(/\{[^}]*\}|<[^>]*>/g, '{}').toLowerCase()));
  return `/${segments.join('/')}`;
}

/** Joins a base path and a path for display (`/v1` + `/orders` → `/v1/orders`), case and parameters kept. */
function joinForDisplay(base, path) {
  const segments = `${base ?? ''}/${path ?? ''}`.split('/').filter((s) => s !== '');
  return `/${segments.join('/')}`;
}

/**
 * Matches operations to routes (pure).
 *
 * @param {{routes: Array<{id: number, method: string, path: string, file: string}>,
 *          operations: Array<{id: number, method: string, path: string, basePaths: string[], file: string}>}} input
 * @returns {Array<{status: 'documented'|'undocumented'|'declared_not_found', method: string, path: string,
 *                  routeId: number|null, routeFile: string|null, operationId: number|null, specFile: string|null}>}
 */
export function matchRouteDocs({ routes, operations }) {
  const byKey = new Map();
  for (const r of routes) {
    const key = normaliseRoutePath(r.path);
    const list = byKey.get(key);
    if (list) list.push(r);
    else byKey.set(key, [r]);
  }

  const documentedBy = new Map();
  const notFound = [];
  for (const op of operations) {
    const method = String(op.method).toUpperCase();
    const keys = [];
    for (const base of [...(op.basePaths ?? []), '']) {
      const key = normaliseRoutePath(`${base}/${op.path}`);
      if (!keys.includes(key)) keys.push(key);
    }
    let matched = [];
    for (const key of keys) {
      matched = (byKey.get(key) ?? []).filter((r) => {
        const m = String(r.method).toUpperCase();
        return m === method || m === 'ALL';
      });
      if (matched.length > 0) break;
    }
    if (matched.length === 0) notFound.push(op);
    for (const r of matched) if (!documentedBy.has(r.id)) documentedBy.set(r.id, op);
  }

  const rows = [];
  for (const r of routes) {
    const op = documentedBy.get(r.id) ?? null;
    rows.push({
      status: op ? 'documented' : 'undocumented',
      method: String(r.method).toUpperCase(),
      path: r.path,
      routeId: r.id,
      routeFile: r.file,
      operationId: op ? op.id : null,
      specFile: op ? op.file : null,
    });
  }
  for (const op of notFound) {
    rows.push({
      status: 'declared_not_found',
      method: String(op.method).toUpperCase(),
      path: joinForDisplay(op.basePaths?.[0] ?? '', op.path),
      routeId: null,
      routeFile: null,
      operationId: op.id,
      specFile: op.file,
    });
  }
  return rows;
}

function parseBasePaths(json) {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [''];
  } catch {
    return [''];
  }
}

/**
 * Loads the commit's routes and OpenAPI operations (a blob at several paths
 * counts once, at its first path) and matches them.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, isExcludedPath?: (path: string) => boolean}} opts
 * @returns {{rows: ReturnType<typeof matchRouteDocs>,
 *            stats: {files: number, parsed: number, tooLarge: number, unparsed: number, remoteRefs: number,
 *                    operations: number, documented: number, undocumented: number, declaredNotFound: number}}}
 */
export function loadRouteDocs(db, { commitSha, isExcludedPath = () => false }) {
  const stats = {
    files: 0,
    parsed: 0,
    tooLarge: 0,
    unparsed: 0,
    remoteRefs: 0,
    operations: 0,
    documented: 0,
    undocumented: 0,
    declaredNotFound: 0,
  };
  const fileRows = db
    .prepare(
      `SELECT t.path, f.blob_sha, f.status, f.base_paths, f.remote_ref_count
         FROM raw_tree_entry t
         JOIN raw_openapi_file f ON f.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?
        ORDER BY t.path`,
    )
    .all(commitSha);
  const files = new Map();
  for (const f of fileRows) {
    if (files.has(f.blob_sha) || isExcludedPath(f.path)) continue;
    files.set(f.blob_sha, { path: f.path, basePaths: parseBasePaths(f.base_paths) });
    stats.files++;
    if (f.status === 'parsed') stats.parsed++;
    else if (f.status === 'too_large') stats.tooLarge++;
    else stats.unparsed++;
    stats.remoteRefs += f.remote_ref_count;
  }
  if (stats.parsed === 0) return { rows: [], stats };

  const operations = [];
  const seenOps = new Set();
  const opRows = db
    .prepare(
      `SELECT t.path AS file, o.id, o.blob_sha, o.method, o.path
         FROM raw_tree_entry t
         JOIN raw_openapi_operation o ON o.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?
        ORDER BY t.path, o.line, o.id`,
    )
    .all(commitSha);
  for (const o of opRows) {
    const file = files.get(o.blob_sha);
    if (!file || file.path !== o.file || seenOps.has(o.id)) continue;
    seenOps.add(o.id);
    operations.push({ id: o.id, method: o.method, path: o.path, basePaths: file.basePaths, file: file.path });
  }
  stats.operations = operations.length;

  const routes = [];
  const seenRoutes = new Set();
  const routeRows = db
    .prepare(
      `SELECT t.path AS file, r.id, r.method, r.path
         FROM raw_tree_entry t
         JOIN raw_route r ON r.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?
        ORDER BY t.path, r.line, r.id`,
    )
    .all(commitSha);
  for (const r of routeRows) {
    if (seenRoutes.has(r.id) || isExcludedPath(r.file)) continue;
    seenRoutes.add(r.id);
    routes.push({ id: r.id, method: r.method, path: r.path, file: r.file });
  }

  const rows = matchRouteDocs({ routes, operations });
  for (const r of rows) {
    if (r.status === 'documented') stats.documented++;
    else if (r.status === 'undocumented') stats.undocumented++;
    else stats.declaredNotFound++;
  }
  return { rows, stats };
}
