// Flask route rules (CALLG-005, FR-130), for Python.
//
// Applies to a file that imports `flask`. Route objects are names assigned
// `Flask(...)` or `Blueprint(name, import_name, url_prefix=...)`;
// `parent.register_blueprint(bp, url_prefix=...)` mounts a blueprint (also
// nested blueprints). As in Flask, a url_prefix given at registration
// replaces the blueprint's own; the full prefix is the parent's prefix
// joined with it. A function decorated `@obj.route(rule, methods=[...])` is a
// route, one row per method (GET when none; Flask's automatic HEAD / OPTIONS
// are not recorded); `@obj.get / post / put / delete / patch(rule)` give that
// method. The handler is the decorated function's symbol, handler_text its
// name; the line is the decorator's. `add_url_rule`, a blueprint registered
// from another file, and non-literal rules or prefixes are not applied.
import { decoratedRoutes, importsModule, methodsArgument, pathArgument, routeObjects } from './python.js';
import { joinRoutePaths } from './common.js';

export const FRAMEWORK = 'flask';

const METHOD_DECORATORS = new Map([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['delete', 'DELETE'],
  ['patch', 'PATCH'],
]);

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']);

const SPEC = {
  constructors: new Map([
    ['Flask', null],
    ['Blueprint', 'url_prefix'],
  ]),
  mountMethod: 'register_blueprint',
  mountPrefix: 'url_prefix',
  combine: (parent, mountPrefix, own) => joinRoutePaths(parent, mountPrefix ?? own),
};

function decoratorRoutes(name, call) {
  let methods;
  if (METHOD_DECORATORS.has(name)) methods = [METHOD_DECORATORS.get(name)];
  else if (name === 'route') {
    const value = call.keywords.get('methods');
    methods = value ? methodsArgument(value, HTTP_METHODS) : ['GET'];
  } else return null;
  const path = pathArgument(call, 'rule');
  if (!methods || path === null) return null;
  return { methods, path };
}

/**
 * Flask routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectFlaskRoutes({ root, imports, symbols }) {
  if (!importsModule(imports, 'flask')) return [];
  return decoratedRoutes(root, symbols, FRAMEWORK, routeObjects(root, SPEC), decoratorRoutes);
}
