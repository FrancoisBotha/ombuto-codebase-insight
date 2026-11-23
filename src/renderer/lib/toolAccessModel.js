// View-model for Settings > MCP (epic 36 §6, TOOLS-005, TOOLS-009). Pure
// functions: the scope rows, the "Recent tool calls" table rows and the
// "Available tools" table rows (from each registry tool's input schema).

const DASH = '—';
const pad = (n) => String(n).padStart(2, '0');

/** The four scopes, in TOOL_SCOPES order, with what each lets the tools read. metrics can't be turned off. */
export const SCOPE_ROWS = Object.freeze([
  { id: 'metrics', label: 'Metrics and reports', detail: 'metric_* and report_* tables: health, hotspots, flow reach, risks, dependencies. Always on.', fixed: true },
  { id: 'raw', label: 'Raw analysis', detail: 'raw_* tables without file contents: modules, symbols, the call graph, commit history.', fixed: false },
  { id: 'source', label: 'Source code', detail: 'File contents and the full-text index (search_code, read_file).', fixed: false },
  { id: 'ai', label: 'AI outputs', detail: 'Stored AI answers, summaries and diagrams, and guard decisions. Labelled model-generated.', fixed: false },
]);

/** An ISO time as local "YYYY-MM-DD HH:MM:SS". */
export function formatCallTime(iso) {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return DASH;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// The statuses src/mcp/mcpHandler.js logs, plus a tool's own error codes.
const STATUS_TONES = { ok: 'green', disabled: 'neutral', no_database: 'yellow', timeout: 'yellow', failed: 'red', error: 'red', rejected: 'red' };

/** Table rows for the recent calls (already newest first). */
export function toolCallRows(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.map((e, i) => ({
    key: `${e?.time ?? ''}#${i}`,
    time: formatCallTime(e?.time),
    caller: e?.caller || 'mcp',
    tool: e?.tool || DASH,
    rows: Number.isFinite(e?.rows) ? `${e.rows}${e.truncated ? '+' : ''}` : DASH,
    rowsTitle: e?.truncated ? 'Truncated: more rows matched than were returned' : null,
    duration: Number.isFinite(e?.durationMs) ? `${e.durationMs} ms` : DASH,
    status: e?.status || DASH,
    statusTone: STATUS_TONES[e?.status] ?? 'neutral',
  }));
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A JSON-schema property's type as shown in the table: "string", "integer", "string[]". */
function argType(p) {
  if (p?.type === 'array') return `${p.items?.type ?? 'any'}[]`;
  return typeof p?.type === 'string' ? p.type : 'any';
}

/** What a property accepts beyond its type: the enum values, or a numeric range / length cap. */
function argAllowed(p) {
  if (Array.isArray(p?.enum)) return p.enum.map(String).join(', ');
  const min = Number.isFinite(p?.minimum) ? p.minimum : null;
  const max = Number.isFinite(p?.maximum) ? p.maximum : null;
  if (min !== null && max !== null) return `${min} to ${max}`;
  if (min !== null) return `at least ${min}`;
  if (max !== null) return `at most ${max}`;
  if (Number.isFinite(p?.maxLength)) return `up to ${p.maxLength} characters`;
  return '';
}

/**
 * The arguments of one tool from its input schema, required ones first, each
 * as { name, type, required, allowed, description }.
 * @param {object} schema  the tool's JSON-schema inputSchema
 */
export function toolArgRows(schema) {
  const props = isPlainObject(schema?.properties) ? schema.properties : {};
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  return Object.entries(props)
    .map(([name, p]) => ({ name, type: argType(p), required: required.has(name), allowed: argAllowed(p), description: typeof p?.description === 'string' ? p.description : '' }))
    .sort((a, b) => Number(b.required) - Number(a.required));
}

const SCOPE_LABELS = Object.freeze(Object.fromEntries(SCOPE_ROWS.map((s) => [s.id, s.label])));

/**
 * Rows for the "Available tools" table: every registry tool in registry order,
 * marked off when its scope is turned off (metrics is always on).
 * @param {Array<{name: string, description: string, scope: string, rowCap?: number, inputSchema?: object}>} tools
 * @param {{metrics?: boolean, raw?: boolean, source?: boolean, ai?: boolean}} [scopes]
 */
export function availableToolRows(tools, scopes = {}) {
  if (!Array.isArray(tools)) return [];
  return tools
    .filter((t) => typeof t?.name === 'string' && t.name)
    .map((t) => ({
      key: t.name,
      name: t.name,
      description: typeof t.description === 'string' ? t.description : '',
      scope: t.scope,
      scopeLabel: SCOPE_LABELS[t.scope] ?? t.scope ?? DASH,
      maxRows: Number.isFinite(t.rowCap) ? String(t.rowCap) : DASH,
      args: toolArgRows(t.inputSchema),
      off: t.scope !== 'metrics' && scopes?.[t.scope] === false,
    }));
}
