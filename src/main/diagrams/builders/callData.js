// Read-only lookups over the Epic 19 call tables for the call graph and
// request flow builders (CALLG-007): functions by scope, resolved call edges
// both ways, calls into packages, per-function call counts, call-site labels,
// routes and the conditions around a call site.
//
// A function is identified across rebuilds by its path, qualified name and
// first line (functionKey), never by its raw_symbol row id, so the same
// commit and options give the same model however the rows were numbered.
//
// Conditions (FR-132) are read from the caller's source text, never
// evaluated: walking up from the call line to the function's first line, the
// innermost enclosing line (less indented than the lines below it) that
// starts with a branch keyword (if / else / elif / switch / case / default /
// catch / except / when / match / unless) marks the call 'opt', with a loop
// keyword (for / foreach / while / do / loop) 'loop'. Language-agnostic and
// approximate by design, like the call graph itself.
import { compareStrings, sourceAt } from '../../../shared/diagrams/diagramModel.js';

/** raw_symbol kinds that make calls and can be called. */
export const FUNCTION_KINDS = Object.freeze(['function', 'method', 'property']);
/** raw_symbol kinds that own methods (participants in a request flow). */
const TYPE_KINDS = new Set(['class', 'interface', 'struct', 'enum', 'type', 'trait', 'module']);

const LABEL_MAX = 80;
const CONDITION_MAX = 60;

const OPT_RE = /^(?:else\s+if|if|else|elif|elsif|switch|case|default|catch|except|when|match|unless|select)\b/;
const LOOP_RE = /^(?:for|foreach|while|do|loop|until)\b/;
const COMMENT_RE = /^(?:\/\/|#|\/\*|\*|--)/;

const cap = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** Stable function key: path, qualified name and first line. */
export const functionKey = (fn) => `${fn.path}#${fn.qualifiedName}@${fn.startLine}`;

function toFunction(row, path) {
  return {
    symbolId: row.id,
    path,
    kind: row.kind,
    name: row.name,
    qualifiedName: row.qualified_name ?? row.name,
    startLine: row.start_line,
    endLine: row.end_line,
    typeText: row.type_text ?? null,
    parentId: row.parent_id ?? null,
  };
}

/**
 * @param {ReturnType<import('../diagramContext.js').createDiagramContext>} ctx
 */
export function createCallData(ctx) {
  const { db, commitSha } = ctx;
  const symStmt = db.prepare(
    'SELECT id, blob_sha, parent_id, kind, name, qualified_name, start_line, end_line, type_text FROM raw_symbol WHERE id = ?',
  );
  const outStmt = db.prepare(
    `SELECT to_symbol_id, call_count, resolution, from_path, to_path, line, via FROM metric_call_edge
      WHERE commit_sha = ? AND from_symbol_id = ? AND from_path = ?`,
  );
  const inStmt = db.prepare(
    `SELECT from_symbol_id, call_count, resolution, from_path, to_path, line, via FROM metric_call_edge
      WHERE commit_sha = ? AND to_symbol_id = ? AND to_path = ?`,
  );
  const extStmt = db.prepare(
    'SELECT package, call_count, line FROM metric_call_external WHERE commit_sha = ? AND from_symbol_id = ? AND from_path = ?',
  );
  const countStmt = db.prepare(
    'SELECT call_count, unresolved_count FROM metric_call_count WHERE commit_sha = ? AND symbol_id = ? AND path = ?',
  );
  const rawCallStmt = db.prepare('SELECT callee_name, receiver_text, kind, line FROM raw_call WHERE caller_symbol_id = ?');
  const contentStmt = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?');
  const fnByNameStmt = db.prepare(
    `SELECT id, blob_sha, parent_id, kind, name, qualified_name, start_line, end_line, type_text FROM raw_symbol
      WHERE blob_sha = ? AND kind IN (${FUNCTION_KINDS.map(() => '?').join(', ')}) AND (qualified_name = ? OR name = ?)`,
  );

  const symbols = new Map();
  const symbol = (id) => {
    if (id === null || id === undefined) return null;
    if (!symbols.has(id)) symbols.set(id, symStmt.get(id) ?? null);
    return symbols.get(id);
  };
  const fnAt = (id, path) => {
    const row = symbol(id);
    return row ? toFunction(row, path) : null;
  };

  const linesCache = new Map();
  const linesOf = (path) => {
    if (!linesCache.has(path)) {
      const blob = ctx.blobOf(path);
      const content = blob ? contentStmt.get(blob)?.content : null;
      linesCache.set(path, typeof content === 'string' ? content.split(/\r?\n/) : null);
    }
    return linesCache.get(path);
  };

  const rawCalls = new Map();
  const callsOf = (fn) => {
    if (!rawCalls.has(fn.symbolId)) {
      rawCalls.set(
        fn.symbolId,
        rawCallStmt
          .all(fn.symbolId)
          .sort((a, b) => a.line - b.line || compareStrings(a.callee_name, b.callee_name) || compareStrings(a.receiver_text ?? '', b.receiver_text ?? '') || compareStrings(a.kind, b.kind)),
      );
    }
    return rawCalls.get(fn.symbolId);
  };

  /** Edge rows out of / into fn, ordered by call line then the other end's key; excluded paths dropped. */
  const byLineThenKey = (a, b) => a.line - b.line || compareStrings(functionKey(a.fn), functionKey(b.fn));
  const edgeOut = (fn) =>
    outStmt
      .all(commitSha, fn.symbolId, fn.path)
      .filter((r) => ctx.isIncluded(r.to_path))
      .map((r) => ({ fn: fnAt(r.to_symbol_id, r.to_path), callCount: r.call_count, resolution: r.resolution, via: r.via ?? null, path: r.from_path, line: r.line }))
      .filter((e) => e.fn)
      .sort(byLineThenKey);
  const edgeIn = (fn) =>
    inStmt
      .all(commitSha, fn.symbolId, fn.path)
      .filter((r) => ctx.isIncluded(r.from_path))
      .map((r) => ({ fn: fnAt(r.from_symbol_id, r.from_path), callCount: r.call_count, resolution: r.resolution, via: r.via ?? null, path: r.from_path, line: r.line }))
      .filter((e) => e.fn)
      .sort((a, b) => compareStrings(functionKey(a.fn), functionKey(b.fn)) || a.line - b.line);

  return {
    symbol,

    /** Function in `path` named `name` (qualified first), optionally the one at / around `line`; null when absent. */
    findFunction(path, name, line = null) {
      if (!ctx.isIncluded(path)) return null;
      const rows = fnByNameStmt
        .all(ctx.blobOf(path), ...FUNCTION_KINDS, name, name)
        .sort((a, b) => a.start_line - b.start_line || compareStrings(a.qualified_name ?? a.name, b.qualified_name ?? b.name));
      const qualified = rows.filter((r) => (r.qualified_name ?? r.name) === name);
      let pool = qualified.length > 0 ? qualified : rows;
      if (line !== null) {
        const exact = pool.filter((r) => r.start_line === line);
        pool = exact.length > 0 ? exact : pool.filter((r) => r.start_line <= line && line <= r.end_line);
      }
      return pool.length > 0 ? toFunction(pool[0], path) : null;
    },

    /** A function by symbol id (a route's handler) in `path`, or null. */
    functionById(id, path) {
      const row = symbol(id);
      return row && FUNCTION_KINDS.includes(row.kind) ? toFunction(row, path) : null;
    },

    /** Unique function named `text` (qualified, else plain last segment) in the analysed tree, or null. */
    functionNamed(text) {
      if (!/^[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*$/.test(text)) return null;
      const qualified = text.replace(/::/g, '.');
      const last = qualified.split('.').at(-1);
      const rows = db
        .prepare(
          `SELECT s.id, s.blob_sha, s.parent_id, s.kind, s.name, s.qualified_name, s.start_line, s.end_line, s.type_text, t.path
             FROM raw_symbol s JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha AND t.commit_sha = ?
            WHERE s.kind IN (${FUNCTION_KINDS.map(() => '?').join(', ')}) AND s.name = ?`,
        )
        .all(commitSha, ...FUNCTION_KINDS, last)
        .filter((r) => ctx.isIncluded(r.path) && !ctx.isGenerated(r.path));
      const exact = rows.filter((r) => (r.qualified_name ?? r.name) === qualified);
      const pool = exact.length > 0 ? exact : qualified === last ? rows : [];
      return pool.length === 1 ? toFunction(pool[0], pool[0].path) : null;
    },

    callees: edgeOut,
    callers: edgeIn,

    /** Calls into packages from fn: [{ package, callCount, line }] by line, package. */
    externals(fn) {
      return extStmt
        .all(commitSha, fn.symbolId, fn.path)
        .map((r) => ({ package: r.package, callCount: r.call_count, line: r.line }))
        .sort((a, b) => a.line - b.line || compareStrings(a.package, b.package));
    },

    /** { calls, unresolved } made by fn (metric_call_count), zeros without a row. */
    counts(fn) {
      const r = countStmt.get(commitSha, fn.symbolId, fn.path);
      return { calls: r?.call_count ?? 0, unresolved: r?.unresolved_count ?? 0 };
    },

    /** The type owning fn (a class, struct, ...), or null. */
    ownerType(fn) {
      const parent = symbol(fn.parentId);
      return parent && TYPE_KINDS.has(parent.kind) ? parent : null;
    },

    /** Whether fn is itself a type (a constructor call with no constructor symbol). */
    isType: (fn) => TYPE_KINDS.has(fn.kind),

    /**
     * The call text at a site, as written without arguments: 'await svc.create()',
     * 'new Order()'. Prefers the raw_call row at `line` naming `name`; falls back
     * to any row on the line, then `${fallback}()`.
     */
    callLabel(fn, line, name, fallback = name) {
      const rows = callsOf(fn).filter((c) => c.line === line);
      const c = rows.find((r) => r.callee_name === name) ?? rows[0];
      if (!c) return cap(`${fallback}()`, LABEL_MAX);
      const prefix = c.kind === 'new' ? 'new ' : c.kind === 'await' ? 'await ' : '';
      const receiver = c.receiver_text ? `${c.receiver_text}.` : '';
      return cap(`${prefix}${receiver}${c.callee_name}()`, LABEL_MAX);
    },

    /** { id, kind: 'opt'|'loop', label } for the innermost condition around `line` in fn, or null. */
    conditionAt(fn, line) {
      const lines = linesOf(fn.path);
      if (!lines || !Number.isInteger(line) || line < 1 || line > lines.length) return null;
      const indent = (s) => s.length - s.trimStart().length;
      let current = indent(lines[line - 1]);
      for (let n = line - 1; n >= fn.startLine && n >= 1; n--) {
        const raw = lines[n - 1];
        const trimmed = raw.trim();
        if (trimmed === '' || COMMENT_RE.test(trimmed)) continue;
        const ind = indent(raw);
        if (ind >= current) continue;
        current = ind;
        const head = trimmed.replace(/^[})\]]+\s*/, '');
        const kind = OPT_RE.test(head) ? 'opt' : LOOP_RE.test(head) ? 'loop' : null;
        if (kind) {
          const label = cap(head.replace(/\s*[{:]\s*$/, '').replace(/\s+/g, ' '), CONDITION_MAX);
          return { id: `${fn.path}:${n}`, kind, label };
        }
        if (ind === 0) break;
      }
      return null;
    },
  };
}

const RAILS_ROUTES_FILE = /^(?:(.*)\/)?config\/routes(?:\.rb|\/.*)$/;

/**
 * The handlers Transform resolved for rails routes (RAILS-005): a rails
 * raw_route has no handler symbol (its controller action is in another file),
 * so its handler is the http_route row of metric_entry_point with the same
 * `METHOD /path` label whose handler sits under the routes file's app
 * (`<root>/app/`). Returns (file, method, route) → { symbolId, path, name } or
 * null when there is not exactly one such row.
 */
export function railsRouteHandlers(ctx) {
  let byLabel = null;
  return (file, method, route) => {
    if (byLabel === null) {
      byLabel = new Map();
      const rows = ctx.db
        .prepare(
          `SELECT e.label, e.path, e.symbol_id, s.qualified_name, s.name
             FROM metric_entry_point e JOIN raw_symbol s ON s.id = e.symbol_id
            WHERE e.commit_sha = ? AND e.source = 'raw_route' AND e.kind = 'http_route' AND e.rule = 'rails'`,
        )
        .all(ctx.commitSha);
      for (const r of rows) {
        if (!byLabel.has(r.label)) byLabel.set(r.label, []);
        byLabel.get(r.label).push({ symbolId: r.symbol_id, path: r.path, name: r.qualified_name ?? r.name });
      }
    }
    const m = RAILS_ROUTES_FILE.exec(file);
    if (!m) return null;
    const appDir = m[1] ? `${m[1]}/app/` : 'app/';
    const hits = (byLabel.get(`${method} ${route}`) ?? []).filter((h) => h.path.startsWith(appDir) && ctx.isIncluded(h.path));
    return hits.length === 1 ? hits[0] : null;
  };
}

/**
 * The detected routes in the analysed tree (FR-130), ordered by path, method, file, line; excluded files left out.
 * handlerFile is the handler's file: the route's own, or a rails route's controller (RAILS-005), whose
 * handler is then its qualified name (`UsersController#show`).
 */
export function listRoutes(ctx) {
  const railsHandler = railsRouteHandlers(ctx);
  return ctx.db
    .prepare(
      `SELECT t.path AS file, r.framework, r.method, r.path AS route, r.handler_symbol_id, r.handler_text, r.line
         FROM raw_route r JOIN raw_tree_entry t ON t.blob_sha = r.blob_sha AND t.commit_sha = ?`,
    )
    .all(ctx.commitSha)
    .filter((r) => ctx.isIncluded(r.file))
    .map((r) => {
      const rails = r.framework === 'rails' && r.handler_symbol_id === null ? railsHandler(r.file, r.method, r.route) : null;
      return rails ? { ...r, handler_symbol_id: rails.symbolId, handler_text: rails.name, handler_file: rails.path } : r;
    })
    .sort(
      (a, b) =>
        compareStrings(a.route, b.route) ||
        compareStrings(a.method, b.method) ||
        compareStrings(a.file, b.file) ||
        a.line - b.line ||
        compareStrings(a.framework, b.framework),
    )
    .map((r) => ({
      method: r.method,
      path: r.route,
      framework: r.framework,
      file: r.file,
      line: r.line,
      handler: r.handler_text,
      handlerSymbolId: r.handler_symbol_id ?? null,
      handlerFile: r.handler_file ?? r.file,
      source: sourceAt(r.file, r.line),
      scope: { kind: 'route', path: r.file, method: r.method, route: r.route },
    }));
}

/** The route a route scope names (the one at scope.line when given, else the first), or null. */
export function findRoute(ctx, scope) {
  const matches = listRoutes(ctx).filter((r) => r.file === scope.path && r.method === scope.method && r.path === scope.route);
  if (scope.line !== undefined && scope.line !== null) return matches.find((r) => r.line === scope.line) ?? null;
  return matches[0] ?? null;
}

/**
 * The function a scope points at: the function itself, or a route's handler
 * (its symbol, else its handler text resolved to the one function of that
 * name). Returns { fn, route, reason }: fn null with a reason when absent.
 */
export function resolveFocus(ctx, data, scope) {
  if (scope.kind === 'function') {
    const fn = data.findFunction(scope.path, scope.name, scope.line ?? null);
    return fn ? { fn, route: null, reason: null } : { fn: null, route: null, reason: `Function ${scope.name} not found in ${scope.path}` };
  }
  const route = findRoute(ctx, scope);
  if (!route) return { fn: null, route: null, reason: `Route ${scope.method} ${scope.route} not found in ${scope.path}` };
  const fn = (route.handlerSymbolId !== null ? data.functionById(route.handlerSymbolId, route.handlerFile) : null) ?? data.functionNamed(route.handler);
  return { fn, route, reason: fn ? null : 'Route handler not resolved' };
}
