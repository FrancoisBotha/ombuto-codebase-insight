// FastAPI route rules (CALLG-005, FR-130), for Python.
//
// Applies to a file that imports `fastapi`. Route objects are names assigned
// `FastAPI(...)` or `APIRouter(prefix=...)`; `parent.include_router(router,
// prefix=...)` mounts a router, so its full prefix is the parent's prefix,
// the include prefix and the router's own prefix joined (one set of rows per
// include). A function decorated `@obj.get / post / put / delete / patch /
// options / head(path)` is a route with that method; `@obj.api_route(path,
// methods=[...])` gives one row per method (GET when none). The handler is
// the decorated function's symbol, handler_text its name; the line is the
// decorator's. A router included from another file, or a non-literal path or
// prefix, is not applied (the route or mount is skipped).
import { decoratedRoutes, importsModule, methodsArgument, pathArgument, routeObjects } from './python.js';
import { joinRoutePaths } from './common.js';

export const FRAMEWORK = 'fastapi';

const METHOD_DECORATORS = new Map([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['delete', 'DELETE'],
  ['patch', 'PATCH'],
  ['options', 'OPTIONS'],
  ['head', 'HEAD'],
]);

const HTTP_METHODS = new Set(METHOD_DECORATORS.values());

const SPEC = {
  constructors: new Map([
    ['FastAPI', null],
    ['APIRouter', 'prefix'],
  ]),
  mountMethod: 'include_router',
  mountPrefix: 'prefix',
  combine: (parent, mountPrefix, own) => joinRoutePaths(parent, mountPrefix ?? '', own),
};

function decoratorRoutes(name, call) {
  let methods;
  if (METHOD_DECORATORS.has(name)) methods = [METHOD_DECORATORS.get(name)];
  else if (name === 'api_route') {
    const value = call.keywords.get('methods');
    methods = value ? methodsArgument(value, HTTP_METHODS) : ['GET'];
  } else return null;
  const path = pathArgument(call, 'path');
  if (!methods || path === null) return null;
  return { methods, path };
}

/**
 * FastAPI routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectFastApiRoutes({ root, imports, symbols }) {
  if (!importsModule(imports, 'fastapi')) return [];
  return decoratedRoutes(root, symbols, FRAMEWORK, routeObjects(root, SPEC), decoratorRoutes);
}
