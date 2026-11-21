// Shared helpers for the per-language entry point rules (FLOW-001, epic 27
// FR-167). Rules return entry points as
//   { kind, rule, label, handlerSymbolIndex, handlerText, line, syntheticCaller? }
// (see src/worker/parse/entryPoints/index.js and raw_entry_point in Schema.ddl).

/** handler_text of an entry point whose handler is the blob's own top-level code with no caller symbol. */
export const MODULE_HANDLER = '<module>';

/** Entry point kinds (raw_entry_point.kind, epic 27 §3). FLOW-001 produces `main`, FLOW-007 `ipc` and `event`, FLOW-008 `job` and `message`. */
export const ENTRY_KINDS = Object.freeze(['main', 'http_route', 'cli_command', 'job', 'message', 'ipc', 'event', 'public_api', 'test', 'user']);

/** A `main` entry point. */
export function mainEntry({ rule, label, handlerSymbolIndex = null, handlerText, line, syntheticCaller }) {
  const entry = { kind: 'main', rule, label, handlerSymbolIndex, handlerText, line };
  if (syntheticCaller) entry.syntheticCaller = syntheticCaller;
  return entry;
}

/** A `job` or `message` entry point (FLOW-008). The handler is a declared symbol, so it never has a synthetic caller. */
export function familyEntry({ kind, rule, label, handlerSymbolIndex = null, handlerText, line }) {
  return { kind, rule, label, handlerSymbolIndex, handlerText, line };
}

/** Longest label kept (a long pattern or queue expression is cut and ends in `…`). */
export const MAX_LABEL_LENGTH = 120;

/** `text` capped at MAX_LABEL_LENGTH. */
export function capLabel(text) {
  return text.length > MAX_LABEL_LENGTH ? `${text.slice(0, MAX_LABEL_LENGTH - 1)}…` : text;
}

/** Index of the first symbol matching `pred`, or null. */
export function findSymbolIndex(symbols, pred) {
  const i = symbols.findIndex(pred);
  return i === -1 ? null : i;
}

/** Index of the top-level (no parent) function symbol named `name`, or null. */
export function topLevelFunctionIndex(symbols, name) {
  return findSymbolIndex(symbols, (s) => s.kind === 'function' && s.name === name && s.parentIndex === null);
}

/** Index of the symbol of `kind` named `name` declared by `node` (same start line), or null. */
export function symbolIndexForNode(symbols, node, kind, name) {
  const line = node.startPosition.row + 1;
  return findSymbolIndex(symbols, (s) => s.kind === kind && s.name === name && s.startLine === line);
}

/** True when any of the blob's paths matches `re` (paths use forward slashes). */
export function anyPathMatches(paths, re) {
  return (paths ?? []).some((p) => re.test(p));
}

/** Every node under `root` (pre-order) whose type is in `types`. */
export function descendantsOfType(root, types) {
  const out = [];
  const walk = (node) => {
    for (const child of node.namedChildren) {
      if (types.has(child.type)) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}
