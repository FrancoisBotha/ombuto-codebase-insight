// The insight-mcp JSON-RPC 2.0 handler (TOOLS-004, epic 36 §3.5, FR-201).
//
// A small MCP implementation with no SDK dependency: initialize, ping,
// tools/list and tools/call, and the client notifications (ignored). The
// protocol version is pinned: whatever a client asks for, initialize answers
// MCP_PROTOCOL_VERSION.
//
// Settings > AI tool access is read again for every request (deps.access()),
// so turning it off in the app applies to the next call:
// - off (the default): tools/list is empty and every tools/call answers
//   TOOL_ACCESS_OFF_MESSAGE;
// - on: the registry's tools in the enabled scopes, with the registry's
//   descriptions and input schemas.
//
// Every tools/call, refused or not, is appended to the call log.
//
// Pure of I/O: server.js injects the registry, the settings, the analysis
// check and the log, so this module only shapes messages.

/** The MCP protocol revision this server speaks (pinned, epic 36 §10). */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

export const SERVER_NAME = 'insight-mcp';
export const SERVER_VERSION = '0.1.0';

export const TOOL_ACCESS_OFF_MESSAGE = 'Insight tool access is turned off in Settings';

export const JSONRPC_ERRORS = Object.freeze({
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
});

const INSTRUCTIONS =
  'Read-only tools over Ombuto Codebase Insight\'s analysis of one repository: hotspots, chokepoints, entry points, ' +
  'risks, dependencies, structure, history, source and a guarded read-only run_sql. Results are JSON with rows, total ' +
  'and truncated. Results labelled model_generated are unverified AI output.';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const textResult = (text, isError) => ({ content: [{ type: 'text', text }], isError });

/**
 * @param {object} deps
 * @param {() => {enabled: boolean, scopes: string[]}} deps.access  Settings > AI tool access now
 * @param {(scopes: string[]) => Array<{name: string, description: string, inputSchema: object}>} deps.listTools
 * @param {(name: string, args: object, ctx: {scopes: string[]}) => Promise<object>} deps.callTool  registry callTool
 * @param {() => string|null} deps.analysisProblem  null when the repo has an analysis, else the message to answer
 * @param {{append: Function}} deps.log
 * @param {() => number} [deps.clock]  ms, for durations
 * @returns {{handle: (message: unknown) => Promise<object|null>, parseError: () => object}}
 */
export function createMcpHandler({ access, listTools, callTool, analysisProblem, log, clock = () => performance.now() }) {
  const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
  const error = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  function readAccess() {
    try {
      const a = access();
      return { enabled: a?.enabled === true, scopes: Array.isArray(a?.scopes) ? a.scopes : [] };
    } catch (err) {
      process.stderr.write(`[insight-mcp] could not read Settings > AI tool access: ${err?.message ?? err}\n`);
      return { enabled: false, scopes: [] };
    }
  }

  function initialize() {
    return {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      instructions: INSTRUCTIONS,
    };
  }

  function toolsList() {
    const { enabled, scopes } = readAccess();
    if (!enabled) return { tools: [] };
    return {
      tools: listTools(scopes).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })),
    };
  }

  async function toolsCall(params) {
    const name = params.name;
    const args = params.arguments ?? {};
    const started = clock();
    const finish = (status, result, { rows = 0, truncated = false } = {}) => {
      log.append({ tool: name, args, rows, truncated, status, durationMs: clock() - started });
      return result;
    };

    const { enabled, scopes } = readAccess();
    if (!enabled) return finish('disabled', textResult(TOOL_ACCESS_OFF_MESSAGE, true));
    const problem = analysisProblem();
    if (problem) return finish('no_database', textResult(problem, true));

    let out;
    try {
      out = await callTool(name, args, { scopes });
    } catch (err) {
      return finish('failed', textResult(`${name} failed: ${err?.message ?? err}`, true));
    }
    if (!out?.ok) {
      const code = out?.status ?? out?.error?.code ?? 'failed';
      const message = out?.error?.message ?? 'The tool call failed';
      return finish(code, textResult(`${code}: ${message}`, true));
    }
    const result = out.result;
    const rows = Array.isArray(result.rows) ? result.rows.length : 0;
    return finish('ok', textResult(JSON.stringify(result), false), { rows, truncated: result.truncated === true });
  }

  /**
   * Handles one parsed message. Returns the response, or null for a notification.
   * @param {unknown} msg
   */
  async function handle(msg) {
    if (!isObject(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      // A response from the client (no method) needs no answer.
      if (isObject(msg) && msg.jsonrpc === '2.0' && msg.method === undefined && ('result' in msg || 'error' in msg)) return null;
      return error(isObject(msg) ? msg.id : null, JSONRPC_ERRORS.INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
    }
    const isNotification = !('id' in msg);
    const { id, method } = msg;
    const params = msg.params ?? {};
    if (isNotification) return null;
    if (!isObject(params)) return error(id, JSONRPC_ERRORS.INVALID_PARAMS, 'params must be an object');

    try {
      switch (method) {
        case 'initialize':
          return reply(id, initialize());
        case 'ping':
          return reply(id, {});
        case 'tools/list':
          return reply(id, toolsList());
        case 'tools/call':
          if (typeof params.name !== 'string' || (params.arguments !== undefined && !isObject(params.arguments))) {
            return error(id, JSONRPC_ERRORS.INVALID_PARAMS, 'tools/call needs a tool name and an arguments object');
          }
          return reply(id, await toolsCall(params));
        default:
          return error(id, JSONRPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${method}`);
      }
    } catch (err) {
      return error(id, JSONRPC_ERRORS.INTERNAL_ERROR, err?.message ?? String(err));
    }
  }

  return {
    handle,
    parseError: () => error(null, JSONRPC_ERRORS.PARSE_ERROR, 'Parse error'),
  };
}
