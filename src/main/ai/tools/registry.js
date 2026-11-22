// The Insight tool registry (TOOLS-001, epic 36 §3.2 / §3.4, FR-199).
//
// One registry serves both callers, the MCP server for external agents and
// Ask's Investigate mode. Its only entry points are:
// - listTools(scopes): the tools in the enabled scopes, as { name,
//   description, inputSchema, scope, rowCap } (no handlers);
// - callTool(name, args, ctx): checks the tool exists and its scope is on,
//   checks the arguments against its JSON schema, resolves the commit, then
//   runs the handler on the tools' read-only connection.
//
// callTool never throws for a caller's mistake. It answers
//   { ok: true, result: { commit, rows, total, truncated } }
// or
//   { ok: false, error: { code, message, field? } }
// with code unknown_tool | scope_off | invalid_argument | not_read_only |
// no_database | no_snapshot | failed. An invalid_argument error names the field.
//
// The connection is ctx.db, which must come from openToolsDb (readonly and
// query_only, checked on every call), or the registry opens one itself from
// ctx.repoPath and closes it after the call. It is never the pipeline's
// writer or the main process's connection.
//
// Tools by scope (TOOLS-002, epic 36 §3.4): metrics (metricsTools.js, always
// on), raw (rawTools.js), source (sourceTools.js) and ai (aiTools.js). A tool
// whose scope is off is left out of listTools, and callTool answers scope_off
// with "the <scope> scope is turned off in Settings". Main passes the
// Settings scopes into every call through scopedTools.js.
//
// describe_schema and run_sql (TOOLS-003, sqlTools.js) are always listed;
// run_sql checks the scope of every table it names instead. Its refusals and
// timeouts answer { ok: false, status: 'rejected' | 'timeout', error: { code,
// message } }. It runs in the query host ctx.queryHost (queryHostClient.js),
// or the process-wide one, which starts on the first run_sql call. Handlers
// may be async, and may add fields to the result through `extra`
// (describe_schema's layerRules, run_sql's columns).
import { checkArgs } from './argSchema.js';
import { openToolsDb, isToolsConnection } from './toolsDb.js';
import { METRICS_TOOLS, ToolArgumentError } from './metricsTools.js';
import { RAW_TOOLS } from './rawTools.js';
import { SOURCE_TOOLS } from './sourceTools.js';
import { AI_TOOLS } from './aiTools.js';
import { SQL_TOOLS, SqlToolError } from './sqlTools.js';
import { findLastCompletedRun } from '../../queries/repoQueries.js';
import { TOOL_SCOPES, ALWAYS_ON_TOOL_SCOPE } from '../../../shared/settings/toolScopes.js';

/** The tool scopes (epic 36 §3.4, src/shared/settings/toolScopes.js). `metrics` is always on. */
export const SCOPES = TOOL_SCOPES;
const ALWAYS_ON = ALWAYS_ON_TOOL_SCOPE;

const TOOLS = Object.freeze([...METRICS_TOOLS, ...SQL_TOOLS, ...RAW_TOOLS, ...SOURCE_TOOLS, ...AI_TOOLS]);
const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function enabledScopes(scopes) {
  const on = new Set(scopes === undefined || scopes === null ? SCOPES : [...scopes]);
  on.add(ALWAYS_ON);
  return on;
}

/**
 * The tools a caller with these scopes may use.
 *
 * @param {Iterable<string>} [scopes]  enabled scopes (default: all); metrics is always included
 * @returns {Array<{name: string, description: string, inputSchema: object, scope: string, rowCap: number}>}
 */
export function listTools(scopes) {
  const on = enabledScopes(scopes);
  return TOOLS.filter((t) => on.has(t.scope)).map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: structuredClone(t.inputSchema),
    scope: t.scope,
    rowCap: t.rowCap,
  }));
}

const fail = (code, message, field) => ({ ok: false, error: field === undefined ? { code, message } : { code, message, field } });

/** The latest analysed snapshot: the commit of the last completed run, else the last snapshot recorded. */
function latestCommit(db) {
  const run = findLastCompletedRun(db);
  if (run?.commitSha) return run.commitSha;
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, committed_at DESC LIMIT 1').get()?.commit_sha ?? null;
}

/** An abbreviated or full sha of an analysed commit, as the full sha; null when none matches exactly one. */
function resolveCommit(db, commit) {
  if (commit.length === 40 || commit.length === 64) {
    return db.prepare('SELECT commit_sha FROM raw_snapshot WHERE commit_sha = ?').get(commit)?.commit_sha ?? null;
  }
  const rows = db.prepare('SELECT commit_sha FROM raw_snapshot WHERE substr(commit_sha, 1, ?) = ? LIMIT 2').all(commit.length, commit);
  return rows.length === 1 ? rows[0].commit_sha : null;
}

/**
 * Runs one tool.
 *
 * @param {string} name
 * @param {object} args  the tool's arguments (checked against its schema)
 * @param {{db?: import('better-sqlite3').Database, repoPath?: string, userDataPath?: string,
 *          scopes?: Iterable<string>, ownershipRisksSetting?: 'auto'|boolean, queryHost?: object}} ctx
 *   db: a connection from openToolsDb; or repoPath (+ userDataPath) to open one for this call.
 *   ownershipRisksSetting: the repo's stored setting, passed to get_overview as the Overview screen does.
 *   queryHost: run_sql's query host (createQueryHost); default: the process-wide one.
 * @returns {Promise<{ok: true, result: {commit: string, rows: object[], total: number, truncated: boolean}}
 *                 | {ok: false, error: {code: string, message: string, field?: string}}>}
 */
export async function callTool(name, args, ctx = {}) {
  const tool = typeof name === 'string' ? BY_NAME.get(name) : undefined;
  if (!tool) return fail('unknown_tool', `Unknown tool ${JSON.stringify(name)}`);
  const scopes = enabledScopes(ctx.scopes);
  if (!scopes.has(tool.scope)) {
    return fail('scope_off', `the ${tool.scope} scope is turned off in Settings`);
  }
  const problem = checkArgs(tool.inputSchema, args);
  if (problem) return fail('invalid_argument', problem.message, problem.field);
  const input = args ?? {};

  let db = ctx.db;
  let owned = false;
  if (db === undefined || db === null) {
    if (typeof ctx.repoPath !== 'string') return fail('no_database', 'No Insight database connection was given');
    try {
      db = openToolsDb(ctx.repoPath, { userDataPath: ctx.userDataPath });
      owned = true;
    } catch (err) {
      return fail('no_database', err?.message ?? String(err));
    }
  }
  try {
    if (!isToolsConnection(db)) return fail('not_read_only', 'Tools only run on the read-only connection from openToolsDb');
    let commit;
    if (input.commit !== undefined && input.commit !== null) {
      commit = resolveCommit(db, input.commit);
      if (!commit) return fail('invalid_argument', `commit: ${input.commit} is not an analysed commit`, 'commit');
    } else {
      commit = latestCommit(db);
      if (!commit) return fail('no_snapshot', 'The repository has not been analysed yet');
    }
    const out = await tool.handler(input, { db, commit, scopes, queryHost: ctx.queryHost, ownershipRisksSetting: ctx.ownershipRisksSetting });
    return { ok: true, result: { commit, rows: out.rows, total: out.total, truncated: out.truncated, ...(out.extra ?? {}) } };
  } catch (err) {
    if (err instanceof SqlToolError) return { ok: false, status: err.code, error: { code: err.code, message: err.message } };
    if (err instanceof ToolArgumentError) return fail('invalid_argument', err.message, err.field);
    return fail('failed', `${tool.name} failed: ${err?.message ?? String(err)}`);
  } finally {
    if (owned && db.open) db.close();
  }
}
