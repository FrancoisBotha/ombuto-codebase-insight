// The schema description and the guarded SQL tool (TOOLS-003, epic 36 §3.2 /
// §3.3, FR-200, NFR-068, NFR-069).
//
//   describe_schema  the Schema.ddl tables in the enabled scopes, one row per
//                    table { table, layer, scope, description, columns }, and
//                    the layer rules (result.layerRules)
//   run_sql          one read-only SELECT, or PRAGMA table_info / table_xinfo /
//                    index_list / index_info / foreign_key_list, checked by
//                    sqlGuard.js, run in the query host (queryHostClient.js)
//                    on the tools' read-only connection; @commit is bound to
//                    the analysed commit
//
// Both are always listed (scope metrics, which can't be turned off); run_sql
// applies the scopes per table instead. A refused statement answers
//   { ok: false, status: 'rejected', error: { code: 'rejected', message } }
// and a statement over the time limit
//   { ok: false, status: 'timeout', error: { code: 'timeout', message } }.
//
// Limits (NFR-069): RUN_SQL_DEFAULT_LIMIT rows unless `limit` says otherwise,
// at most RUN_SQL_MAX_LIMIT; cells cut at RUN_SQL_CELL_MAX_CHARS; the rows
// capped at RUN_SQL_MAX_TOKENS estimated tokens (estimatePromptTokens);
// RUN_SQL_TIMEOUT_MS per statement. `truncated` is true when any of them cut
// the result. Only src/main/ai/tools/ imports this module.
import { estimatePromptTokens } from '../snippetBudget.js';
import { checkSql, READ_PRAGMAS } from './sqlGuard.js';
import { loadSchemaCatalog } from './schemaCatalog.js';
import { CELL_MAX_CHARS } from './sqlResult.js';
import { defaultQueryHost, RUN_SQL_TIMEOUT_MS } from './queryHostClient.js';
import { schema, limitArg } from './toolHelpers.js';

export { READ_PRAGMAS, RUN_SQL_TIMEOUT_MS };

export const RUN_SQL_DEFAULT_LIMIT = 100;
export const RUN_SQL_MAX_LIMIT = 500;
export const RUN_SQL_CELL_MAX_CHARS = CELL_MAX_CHARS;
export const RUN_SQL_MAX_TOKENS = 6000;
export const RUN_SQL_MAX_SQL_CHARS = 20_000;

/** A run_sql refusal or timeout; the registry answers it as status `code`. */
export class SqlToolError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SqlToolError';
    this.code = code;
  }
}

/** Estimated tokens of rows as a tool result message. */
const tokensOf = (rows) => estimatePromptTokens([{ role: 'tool', content: JSON.stringify(rows) }]);

/** The leading rows that fit in `maxTokens`. */
export function capTokens(rows, maxTokens = RUN_SQL_MAX_TOKENS) {
  if (tokensOf(rows) <= maxTokens) return rows;
  // JSON of an array is its rows' JSON joined by commas, inside brackets; the
  // estimate is chars / 4, so grow by row length, then confirm.
  const kept = [];
  let chars = 2;
  for (const r of rows) {
    const len = JSON.stringify(r).length + (kept.length > 0 ? 1 : 0);
    if (Math.ceil((chars + len) / 4) + 8 > maxTokens) break;
    kept.push(r);
    chars += len;
  }
  while (kept.length > 0 && tokensOf(kept) > maxTokens) kept.pop();
  return kept;
}

const def = (d) => Object.freeze({ scope: 'metrics', ...d });

export const SQL_TOOLS = Object.freeze([
  def({
    name: 'describe_schema',
    description: 'The insight.db tables and columns run_sql can read in the enabled scopes, with each table\'s layer and the layer rules.',
    rowCap: 1000,
    inputSchema: schema({}),
    handler(_args, { scopes }) {
      const catalog = loadSchemaCatalog();
      const rows = [...catalog.tables.values()]
        .filter((t) => scopes.has(t.scope))
        .map((t) => ({
          table: t.table,
          layer: t.layer,
          scope: t.scope,
          description: t.description,
          columns: t.columns.map((c) => ({ ...c })),
        }));
      return {
        rows,
        total: rows.length,
        truncated: false,
        extra: {
          layerRules:
            `${catalog.layerRules}\n` +
            'run_sql reads these tables and sqlite_schema only, one read-only SELECT at a time ' +
            `(or PRAGMA ${READ_PRAGMAS.join(', ')}); @commit is the analysed commit. ` +
            'Columns marked masked show [masked] and cannot be named in a query.',
        },
      };
    },
  }),
  def({
    name: 'run_sql',
    description: 'Runs one read-only SELECT (or a read pragma) on insight.db for questions the other tools do not cover; see describe_schema.',
    rowCap: RUN_SQL_MAX_LIMIT,
    inputSchema: schema(
      {
        sql: {
          type: 'string',
          minLength: 1,
          maxLength: RUN_SQL_MAX_SQL_CHARS,
          description: 'One SELECT statement, or PRAGMA table_info(table); @commit is the analysed commit',
        },
        limit: limitArg(RUN_SQL_DEFAULT_LIMIT, RUN_SQL_MAX_LIMIT),
      },
      ['sql'],
    ),
    async handler(args, { db, commit, scopes, queryHost }) {
      const check = checkSql(db, args.sql, { catalog: loadSchemaCatalog(), scopes, commit });
      if (!check.ok) throw new SqlToolError('rejected', check.reason);
      const host = queryHost ?? defaultQueryHost();
      const reply = await host.run({
        dbPath: db.name,
        sql: args.sql,
        params: { commit },
        limit: args.limit ?? RUN_SQL_DEFAULT_LIMIT,
        cellMax: RUN_SQL_CELL_MAX_CHARS,
      });
      if (reply.timeout) {
        throw new SqlToolError(
          'timeout',
          `run_sql stopped the query after ${host.timeoutMs / 1000} s; the query host was restarted. Narrow the query or add a LIMIT.`,
        );
      }
      if (!reply.ok) {
        if (reply.code === 'rejected') throw new SqlToolError('rejected', reply.message);
        throw new Error(reply.message);
      }
      const rows = capTokens(reply.rows);
      return {
        rows,
        total: reply.total,
        truncated: reply.total > rows.length || reply.cellsCut > 0,
        extra: { columns: reply.columns },
      };
    },
  }),
]);
