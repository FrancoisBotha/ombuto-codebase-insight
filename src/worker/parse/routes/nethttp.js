// Go net/http route rules (FLOW-009, FR-171).
//
// Applies to a Go file that imports `net/http`. Recorded: `X.HandleFunc(
// pattern, handler)` and `X.Handle(pattern, handler)` with exactly two
// arguments and a string literal pattern, on the `http` package
// (DefaultServeMux) or any receiver (a ServeMux, or a router with the same
// API). The pattern is read as Go 1.22 writes it, `[METHOD ][HOST]/[PATH]`:
// the method when given (ALL otherwise), the host dropped, wildcards kept as
// written (`{id}`, `{path...}`) and the end-of-path marker `{$}` dropped. A
// pattern without a `/` is skipped. The handler is the second argument
// (go.js resolveGoHandler). No same-file prefixes: a mux mounted under
// another one with `http.StripPrefix` keeps its own paths.
import { joinRoutePaths, lineOf, walk } from './common.js';
import { goString, resolveGoHandler, selectorCall } from './go.js';

export const FRAMEWORK = 'nethttp';

const REGISTER = new Set(['HandleFunc', 'Handle']);

const METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD', 'CONNECT', 'TRACE']);

/** { method, path } of a ServeMux pattern, or null when it has no path. */
export function parseServeMuxPattern(pattern) {
  let rest = pattern.trim();
  let method = 'ALL';
  const m = /^([A-Z]+)\s+(.*)$/.exec(rest);
  if (m) {
    if (!METHODS.has(m[1])) return null;
    method = m[1];
    rest = m[2].trim();
  }
  const slash = rest.indexOf('/');
  if (slash === -1) return null;
  const segments = rest.slice(slash).split('/').filter((s) => s !== '{$}');
  return { method, path: joinRoutePaths(...segments) };
}

/**
 * net/http routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectNetHttpRoutes({ root, imports, symbols }) {
  if (!imports.some((i) => i.specifier === 'net/http')) return [];
  const routes = [];
  walk(root, (node) => {
    const call = selectorCall(node);
    if (!call || !REGISTER.has(call.name) || call.args.length !== 2) return true;
    const pattern = goString(call.args[0]);
    const parsed = pattern === null ? null : parseServeMuxPattern(pattern);
    if (parsed) routes.push({ framework: FRAMEWORK, ...parsed, ...resolveGoHandler(call.args[1], symbols), line: lineOf(call.nameNode) });
    return true;
  });
  return routes;
}
