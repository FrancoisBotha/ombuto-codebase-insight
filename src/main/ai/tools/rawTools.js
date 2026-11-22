// The raw-scope tools (TOOLS-002, epic 36 §3.2 / §3.4, FR-199): the code's
// structure and history, never file contents.
//
//   list_modules   the Module Graph's modules (moduleQueries.getModuleGraph) with
//                  size, complexity (metric_file summed per module) and imports in / out
//                  (metric_module_edge); 100 by default, at most 500
//   list_symbols   symbols in a file or whose name contains some text, in path and
//                  line order; 100 by default, at most 500
//   get_callers /  the call-graph neighbours of a symbol or a file (metric_call_edge),
//   get_callees    with the edge's strength: exact, import, typed_receiver or
//                  name_only (strongest first); 100 by default, at most 500
//   get_history    commits touching a path (or every commit) reachable from the
//                  analysed commit, newest first (commitHistoryQueries.getCommitList),
//                  with author and dates; 50 by default, at most 500
//
// Every result is { rows, total, truncated }; the registry adds `commit`.
// Only src/main/ai/tools/ imports this module.
import { getModuleGraph } from '../../queries/moduleQueries.js';
import { getCommitList, MAX_COMMIT_PAGE_SIZE } from '../../queries/commitHistoryQueries.js';
import { ToolArgumentError } from './metricsTools.js';
import { schema, capped, limitArg, pathArg, pathPrefixArg, startsWith, escapeLike } from './toolHelpers.js';

/** Call edge strengths, strongest first (metric_call_edge.resolution). */
export const EDGE_STRENGTHS = Object.freeze(['exact', 'import', 'typed_receiver', 'name_only']);

const def = (d) => Object.freeze({ scope: 'raw', ...d });

function fileExists(db, commit, path) {
  return db.prepare('SELECT 1 FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').get(commit, path) !== undefined;
}

function requireFile(db, commit, path, field = 'path') {
  if (!fileExists(db, commit, path)) throw new ToolArgumentError(field, `${JSON.stringify(path)} is not a file in the analysed commit`);
}

/** metric_file totals per Module Graph module: a file belongs to the module that is its module_path or an ancestor of it. */
function moduleComplexity(db, commit, modulePaths) {
  const files = db
    .prepare('SELECT module_path, function_count, complexity_sum, complexity_max FROM metric_file WHERE commit_sha = ?')
    .all(commit);
  const out = new Map(modulePaths.map((m) => [m, { functionCount: 0, complexitySum: 0, complexityMax: 0 }]));
  const byLength = [...modulePaths].sort((a, b) => b.length - a.length);
  for (const f of files) {
    const owner = byLength.find((m) => (m === '.' ? f.module_path === '.' : f.module_path === m || f.module_path.startsWith(`${m}/`)));
    const agg = owner === undefined ? null : out.get(owner);
    if (!agg) continue;
    agg.functionCount += f.function_count;
    agg.complexitySum += f.complexity_sum;
    agg.complexityMax = Math.max(agg.complexityMax, f.complexity_max);
  }
  return out;
}

const SYMBOL_COLUMNS = `s.id AS symbolId, s.kind, s.name, s.qualified_name AS qualifiedName, t.path,
       s.start_line AS startLine, s.end_line AS endLine, s.parent_id AS parentId, s.is_exported AS isExported,
       s.visibility, s.type_text AS typeText, mf.cyclomatic`;

function symbolRow(r) {
  return { ...r, isExported: r.isExported === 1, cyclomatic: r.cyclomatic ?? null };
}

/** The symbols of the commit a get_callers / get_callees call is about; null for a file-level call. */
function targetSymbols(db, commit, args) {
  if (args.symbol === undefined && args.path === undefined) {
    throw new ToolArgumentError('symbol', 'give a symbol (name or qualified name) or a path');
  }
  if (args.path !== undefined) requireFile(db, commit, args.path);
  if (args.symbol === undefined) return null;
  const ids = db
    .prepare(
      `SELECT s.id FROM raw_symbol s
         JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha AND t.commit_sha = @commit
        WHERE (s.name = @symbol OR s.qualified_name = @symbol) AND (@path IS NULL OR t.path = @path)`,
    )
    .all({ commit, symbol: args.symbol, path: args.path ?? null })
    .map((r) => r.id);
  if (ids.length === 0) {
    const where = args.path === undefined ? 'the analysed commit' : JSON.stringify(args.path);
    throw new ToolArgumentError('symbol', `no symbol ${JSON.stringify(args.symbol)} in ${where}`);
  }
  return ids;
}

const STRENGTH_RANK = `CASE e.resolution ${EDGE_STRENGTHS.map((s, i) => `WHEN '${s}' THEN ${i}`).join(' ')} ELSE ${EDGE_STRENGTHS.length} END`;

/** Call edges into (callers) or out of (callees) the target symbols or file. */
function callEdges(db, commit, args, direction) {
  const ids = targetSymbols(db, commit, args);
  const end = direction === 'callers' ? 'to' : 'from';
  const target = ids === null ? `e.${end}_path = @path` : `e.${end}_symbol_id IN (SELECT value FROM json_each(@ids))`;
  const where = `e.commit_sha = @commit AND ${target} AND (@strength IS NULL OR e.resolution = @strength)`;
  const params = { commit, path: args.path ?? null, ids: JSON.stringify(ids ?? []), strength: args.strength ?? null };
  const total = db.prepare(`SELECT COUNT(*) AS n FROM metric_call_edge e WHERE ${where}`).get(params).n;
  const limit = args.limit ?? 100;
  const rows = db
    .prepare(
      `SELECT e.call_count AS callCount, e.resolution AS strength, e.line, e.from_path, e.to_path,
              fs.id AS fromId, fs.name AS fromName, fs.qualified_name AS fromQualified, fs.kind AS fromKind, fs.start_line AS fromLine,
              ts.id AS toId, ts.name AS toName, ts.qualified_name AS toQualified, ts.kind AS toKind, ts.start_line AS toLine
         FROM metric_call_edge e
         JOIN raw_symbol fs ON fs.id = e.from_symbol_id
         JOIN raw_symbol ts ON ts.id = e.to_symbol_id
        WHERE ${where}
        ORDER BY ${STRENGTH_RANK}, ${direction === 'callers' ? 'e.from_path, e.line, e.to_path' : 'e.to_path, ts.start_line, e.from_path, e.line'}
        LIMIT @limit`,
    )
    .all({ ...params, limit })
    .map((r) => ({
      caller: { symbolId: r.fromId, name: r.fromName, qualifiedName: r.fromQualified, kind: r.fromKind, path: r.from_path, startLine: r.fromLine },
      callee: { symbolId: r.toId, name: r.toName, qualifiedName: r.toQualified, kind: r.toKind, path: r.to_path, startLine: r.toLine },
      line: r.line,
      callCount: r.callCount,
      strength: r.strength,
    }));
  return { rows, total, truncated: total > rows.length };
}

const callSchema = () =>
  schema({
    symbol: { type: 'string', minLength: 1, maxLength: 500, description: 'Symbol name or qualified name' },
    path: pathArg('Repo-relative file path: the symbol is in this file, or (without symbol) every function in it'),
    strength: { type: 'string', enum: [...EDGE_STRENGTHS], description: 'Only edges of this strength' },
    limit: limitArg(100, 500),
  });

/** Every commit reachable from the analysed commit, newest first, as getCommitList pages them. */
function allCommits(db, commit) {
  const out = [];
  for (let offset = 0; ; offset += MAX_COMMIT_PAGE_SIZE) {
    const page = getCommitList(db, commit, { offset, limit: MAX_COMMIT_PAGE_SIZE });
    out.push(...page.commits);
    if (!page.hasMore) return out;
  }
}

/** raw_commit_file rows for a path or folder (old paths of renames included), by commit sha. */
function filesTouching(db, path) {
  const exact = path.replace(/\/+$/, '');
  const prefix = `${escapeLike(exact)}/%`;
  const rows = db
    .prepare(
      `SELECT commit_sha, path, old_path, change_type, lines_added, lines_deleted FROM raw_commit_file
        WHERE path = @exact OR path LIKE @prefix ESCAPE '\\' OR old_path = @exact OR old_path LIKE @prefix ESCAPE '\\'
        ORDER BY path`,
    )
    .all({ exact, prefix });
  const byCommit = new Map();
  for (const r of rows) {
    if (!byCommit.has(r.commit_sha)) byCommit.set(r.commit_sha, []);
    byCommit.get(r.commit_sha).push({
      path: r.path,
      oldPath: r.old_path,
      changeType: r.change_type,
      linesAdded: r.lines_added,
      linesDeleted: r.lines_deleted,
    });
  }
  return byCommit;
}

export const RAW_TOOLS = Object.freeze([
  def({
    name: 'list_modules',
    description: 'Folder-level modules with file count, lines, complexity, fan-in / fan-out and imports in / out.',
    rowCap: 500,
    inputSchema: schema({ path_prefix: pathPrefixArg, limit: limitArg(100, 500) }),
    handler(args, { db, commit }) {
      const graph = getModuleGraph(db, commit);
      const modules = graph.modules.filter((m) => startsWith(args.path_prefix)(m.path));
      const complexity = moduleComplexity(db, commit, graph.modules.map((m) => m.path));
      const importsOut = new Map();
      const importsIn = new Map();
      for (const e of graph.edges) {
        importsOut.set(e.from, (importsOut.get(e.from) ?? 0) + e.importCount);
        importsIn.set(e.to, (importsIn.get(e.to) ?? 0) + e.importCount);
      }
      const rows = modules.map((m) => ({
        ...m,
        ...complexity.get(m.path),
        importsIn: importsIn.get(m.path) ?? 0,
        importsOut: importsOut.get(m.path) ?? 0,
      }));
      return capped(rows, args.limit ?? 100);
    },
  }),

  def({
    name: 'list_symbols',
    description: 'Symbols (functions, classes, methods, types, ...) in a file or whose name contains some text, with lines and complexity.',
    rowCap: 500,
    inputSchema: schema({
      path: pathArg('Only symbols in this file'),
      name: { type: 'string', minLength: 1, maxLength: 200, description: 'Name or qualified name contains this text (case-insensitive)' },
      kind: { type: 'string', maxLength: 50, description: 'Only symbols of this kind (function, method, class, ...)' },
      limit: limitArg(100, 500),
    }),
    handler(args, { db, commit }) {
      if (args.path === undefined && args.name === undefined) throw new ToolArgumentError('path', 'give a path or a name');
      if (args.path !== undefined) requireFile(db, commit, args.path);
      const where = `t.commit_sha = @commit
        AND (@path IS NULL OR t.path = @path)
        AND (@name IS NULL OR lower(s.name) LIKE @name ESCAPE '\\' OR lower(s.qualified_name) LIKE @name ESCAPE '\\')
        AND (@kind IS NULL OR s.kind = @kind)`;
      const params = {
        commit,
        path: args.path ?? null,
        name: args.name === undefined ? null : `%${escapeLike(args.name.toLowerCase())}%`,
        kind: args.kind ?? null,
      };
      const from = 'FROM raw_symbol s JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha LEFT JOIN metric_function mf ON mf.symbol_id = s.id';
      const total = db.prepare(`SELECT COUNT(*) AS n ${from} WHERE ${where}`).get(params).n;
      const rows = db
        .prepare(`SELECT ${SYMBOL_COLUMNS} ${from} WHERE ${where} ORDER BY t.path, s.start_line, s.id LIMIT @limit`)
        .all({ ...params, limit: args.limit ?? 100 })
        .map(symbolRow);
      return { rows, total, truncated: total > rows.length };
    },
  }),

  def({
    name: 'get_callers',
    description: 'Functions that call a symbol (or any function in a file), with the call edge strength: exact, import, typed_receiver or name_only.',
    rowCap: 500,
    inputSchema: callSchema(),
    handler(args, { db, commit }) {
      return callEdges(db, commit, args, 'callers');
    },
  }),

  def({
    name: 'get_callees',
    description: 'Functions a symbol (or any function in a file) calls, with the call edge strength: exact, import, typed_receiver or name_only.',
    rowCap: 500,
    inputSchema: callSchema(),
    handler(args, { db, commit }) {
      return callEdges(db, commit, args, 'callees');
    },
  }),

  def({
    name: 'get_history',
    description: 'Commits touching a file or folder (or every commit), newest first, with author, dates, subject and lines changed.',
    rowCap: 500,
    inputSchema: schema({ path: pathArg('A file path, or a folder for everything under it'), limit: limitArg(50, 500) }),
    handler(args, { db, commit }) {
      const commits = allCommits(db, commit);
      const touching = args.path === undefined ? null : filesTouching(db, args.path);
      const rows = [];
      for (const c of commits) {
        if (touching !== null && !touching.has(c.sha)) continue;
        const row = {
          sha: c.sha,
          committedAt: c.committedAt,
          authoredAt: c.authoredAt,
          author: c.authorName,
          subject: c.subject,
          linesAdded: c.linesAdded,
          linesDeleted: c.linesDeleted,
          filesChanged: c.filesChanged,
          isMerge: c.isMerge,
        };
        if (touching !== null) row.files = touching.get(c.sha);
        rows.push(row);
      }
      return capped(rows, args.limit ?? 50);
    },
  }),
]);
