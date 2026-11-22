// The Insight tool scopes (TOOLS-002, epic 36 §3.4, FR-199), shared by the
// tool registry (src/main/ai/tools/registry.js) and the Settings > AI tool
// access store (src/main/settings/toolAccessStore.js):
//   metrics  metric_* and report_*                 always on
//   raw      raw_* without file contents           on by default
//   source   file contents and the FTS index       on by default
//   ai       stored AI output and guard decisions  on by default
//            (the tables are named only under src/main/ai/, NFR-018)

/** Every scope, in listing order. */
export const TOOL_SCOPES = Object.freeze(['metrics', 'raw', 'source', 'ai']);

/** The scope that can't be turned off. */
export const ALWAYS_ON_TOOL_SCOPE = 'metrics';

/** The scopes Settings can turn off. */
export const TOGGLEABLE_TOOL_SCOPES = Object.freeze(TOOL_SCOPES.filter((s) => s !== ALWAYS_ON_TOOL_SCOPE));

/** Every scope on. */
export const DEFAULT_TOOL_SCOPES = Object.freeze(Object.fromEntries(TOOL_SCOPES.map((s) => [s, true])));
