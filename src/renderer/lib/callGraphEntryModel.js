// Call graph entry points (CALLG-009, epic 19 FR-135): Complexity's Most
// Complex Functions rows and the Files view (function at the cursor) open the
// call graph of a function through store.openDiagram('call_graph', scope).
// The scope matches src/shared/diagrams/callDiagramModel.js:
//   { kind: 'function', path, name, line }   name: qualified name, else plain
//                                            name; line: the first line.
// Pure module, no I/O.

/**
 * The innermost function whose lines contain `line` (nested functions win
 * over the function around them), or null when the line is outside them all.
 * @param {Array<{ startLine: number, endLine?: number|null }>} functions
 * @param {number|null|undefined} line
 */
export function functionAtLine(functions, line) {
  const n = Number(line);
  if (!Array.isArray(functions) || !Number.isFinite(n) || n < 1) return null;
  let best = null;
  for (const f of functions) {
    const a = Number(f?.startLine);
    const b = f?.endLine == null ? a : Number(f.endLine);
    if (!Number.isFinite(a) || !Number.isFinite(b) || n < a || n > b) continue;
    if (!best || b - a < best.span || (b - a === best.span && a > best.a)) best = { f, span: b - a, a };
  }
  return best ? best.f : null;
}

/**
 * The call_graph scope for a function in `path`, or null without one.
 * @param {string} path
 * @param {{ name?: string, qualifiedName?: string|null, startLine?: number }|null} fn
 */
export function callGraphScope(path, fn) {
  if (!path || !fn) return null;
  const name = (fn.qualifiedName || fn.name || '').trim();
  if (!name) return null;
  const scope = { kind: 'function', path, name };
  const line = Math.floor(Number(fn.startLine));
  if (Number.isFinite(line) && line >= 1) scope.line = line;
  return scope;
}
