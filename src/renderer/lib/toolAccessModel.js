// View-model for Settings > AI tool access (epic 36 §6, TOOLS-005). Pure
// functions: the scope rows and the "Recent tool calls" table rows.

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
