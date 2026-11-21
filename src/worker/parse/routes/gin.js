// gin route rules (FLOW-009, FR-171), for Go.
//
// Applies to a Go file that imports `github.com/gin-gonic/gin`. Recorded:
//   - `X.GET / POST / PUT / DELETE / PATCH / HEAD / OPTIONS(path, ...handlers)`
//     and `X.Any(path, ...)` (stored as ALL), with a string literal path;
//   - `X.Handle(method, path, ...handlers)` with string literal method and path.
// The handler is the last argument (go.js resolveGoHandler). `X` is any
// receiver (an engine from gin.Default() / gin.New(), a *gin.RouterGroup
// parameter, a group), since the upper-case method names are gin's own.
//
// Prefixes: `g := parent.Group(path, ...)` (also `=` and `var g = ...`) makes
// g a group of parent under path; a route on g gets one row per chain of
// groups up to a name that is not a group, with the paths joined
// (`api := r.Group("/api")`, `v1 := api.Group("/v1")`, `v1.GET("/users")` →
// `/api/v1/users`). An inline `r.Group("/a").GET(...)` works the same way. A
// group made in another file (a function taking `rg *gin.RouterGroup`) keeps
// its relative paths. Cycles and chains deeper than MAX_GROUP_DEPTH stop there.
import { joinRoutePaths, lineOf, walk } from './common.js';
import { goAssignments, goString, resolveGoHandler, selectorCall } from './go.js';

export const FRAMEWORK = 'gin';

const MAX_GROUP_DEPTH = 8;

const SHORTHAND = new Map([
  ['GET', 'GET'],
  ['POST', 'POST'],
  ['PUT', 'PUT'],
  ['DELETE', 'DELETE'],
  ['PATCH', 'PATCH'],
  ['HEAD', 'HEAD'],
  ['OPTIONS', 'OPTIONS'],
  ['Any', 'ALL'],
]);

const METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS', 'CONNECT', 'TRACE']);

/**
 * gin routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectGinRoutes({ root, imports, symbols }) {
  if (!imports.some((i) => i.specifier === 'github.com/gin-gonic/gin')) return [];

  /** group name → [{ parent: receiver node, path }] */
  const groups = new Map();
  for (const { name, value } of goAssignments(root)) {
    const call = selectorCall(value);
    const path = call?.name === 'Group' ? goString(call.args[0]) : null;
    if (path === null) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push({ parent: call.operand, path });
  }

  /** Full prefixes of a receiver expression. */
  const prefixesOf = (node, seen, depth) => {
    if (depth >= MAX_GROUP_DEPTH) return [''];
    if (node.type === 'identifier') {
      const ups = groups.get(node.text);
      if (!ups || seen.has(node.text)) return [''];
      const next = new Set(seen).add(node.text);
      const out = [];
      for (const { parent, path } of ups) for (const p of prefixesOf(parent, next, depth + 1)) out.push(joinRoutePaths(p, path));
      return [...new Set(out)];
    }
    const call = selectorCall(node);
    const path = call?.name === 'Group' ? goString(call.args[0]) : null;
    if (path === null) return [''];
    return prefixesOf(call.operand, seen, depth + 1).map((p) => joinRoutePaths(p, path));
  };

  const routes = [];
  walk(root, (node) => {
    const call = selectorCall(node);
    if (!call) return true;
    let method;
    let path;
    let handler;
    if (SHORTHAND.has(call.name) && call.args.length >= 2) {
      method = SHORTHAND.get(call.name);
      path = goString(call.args[0]);
      handler = call.args[call.args.length - 1];
    } else if (call.name === 'Handle' && call.args.length >= 3) {
      method = goString(call.args[0]);
      path = goString(call.args[1]);
      handler = call.args[call.args.length - 1];
      if (!METHODS.has(method)) return true;
    } else {
      return true;
    }
    if (path === null) return true;
    const resolved = resolveGoHandler(handler, symbols);
    for (const prefix of prefixesOf(call.operand, new Set(), 0)) {
      routes.push({ framework: FRAMEWORK, method, path: joinRoutePaths(prefix, path), ...resolved, line: lineOf(call.nameNode) });
    }
    return true;
  });
  return routes;
}
