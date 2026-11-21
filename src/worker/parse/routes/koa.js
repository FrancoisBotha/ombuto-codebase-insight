// Koa route rules (FLOW-009, FR-171), for TS / JS / TSX.
//
// Applies to a file that imports or requires `@koa/router` or `koa-router`.
// Router objects are variables initialised with `new X(opts)` or `X(opts)`
// where X is named like a router (`Router`, `KoaRouter`, `koaRouter`), their
// own prefix the `prefix` option when it is a string literal; a later
// `r.prefix(path)` sets it too. Recorded: `r.METHOD(path, ...middleware,
// handler)` and the named form `r.METHOD(name, path, ...)` for METHOD in get,
// post, put, del / delete, patch, options, head, all (stored upper case, del
// as DELETE, all as ALL), on a router object or a receiver named like one
// (`router`, `usersRouter`). `path` is a string literal or an array of them;
// the handler is the last argument (common.js resolveHandler).
//
// Prefixes: `parent.use(path?, child.routes(), ...)` nests child under
// parent: the full prefix is parent's full prefix, the use() path, then
// child's own prefix. A router nested only from another file keeps its own
// prefix. Cycles and chains deeper than MAX_NEST_DEPTH stop there.
import { HTTP_METHODS, joinRoutePaths, lineOf, memberCall, objectProperties, resolveHandler, stringList, stringValue, walk } from './common.js';

export const FRAMEWORK = 'koa';

const MAX_NEST_DEPTH = 8;

const KOA_ROUTER_MODULES = new Set(['@koa/router', 'koa-router']);

/** Constructor names taken to be a Koa router. */
const ROUTER_CONSTRUCTOR = /^(?:[\w$]+\.)?[A-Za-z_$]*[Rr]outer$/;

/** Receiver names taken to be a router without a visible initialiser. */
const ROUTER_LIKE_NAME = /^(?:this\.)?[A-Za-z_$]*(?:router|Router)$/;

const METHODS = new Set([...HTTP_METHODS, 'del']);

/** Receiver key (`router`, `this.router`), or null. */
function receiverKey(node) {
  if (node.type === 'identifier') return node.text;
  if (node.type === 'member_expression' && /^[\w$.]+$/.test(node.text)) return node.text;
  return null;
}

/**
 * Koa router routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectKoaRoutes({ root, imports, symbols }) {
  if (!imports.some((i) => KOA_ROUTER_MODULES.has(i.specifier))) return [];
  /** router key → own prefix */
  const own = new Map();
  /** child key → [{ parent, path }] */
  const mounts = new Map();
  const found = [];

  walk(root, (node) => {
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name');
      const value = node.childForFieldName('value');
      if (name?.type !== 'identifier' || (value?.type !== 'new_expression' && value?.type !== 'call_expression')) return true;
      const callee = value.childForFieldName(value.type === 'new_expression' ? 'constructor' : 'function');
      if (!callee || !ROUTER_CONSTRUCTOR.test(callee.text)) return true;
      const args = value.childForFieldName('arguments');
      const opts = args ? objectProperties(args.namedChildren.find((c) => c.type !== 'comment')) : new Map();
      own.set(name.text, stringValue(opts.get('prefix')) ?? '');
      return true;
    }
    const call = memberCall(node);
    if (!call) return true;
    const method = call.property.text;
    const key = receiverKey(call.object);
    if (!key) return true;
    if (method === 'prefix' && call.args.length === 1) {
      const p = stringValue(call.args[0]);
      if (p !== null) own.set(key, p);
      return true;
    }
    if (method === 'use') {
      const paths = stringList(call.args[0]);
      for (const arg of paths ? call.args.slice(1) : call.args) {
        const inner = memberCall(arg);
        if (!inner || inner.property.text !== 'routes') continue;
        const child = receiverKey(inner.object);
        if (!child) continue;
        if (!mounts.has(child)) mounts.set(child, []);
        mounts.get(child).push({ parent: key, paths: paths ?? [''] });
      }
      return true;
    }
    if (!METHODS.has(method) || call.args.length < 2) return true;
    // Named route: router.get('name', '/path', handler).
    const named = call.args.length >= 3 && stringValue(call.args[0]) !== null && stringList(call.args[1]) !== null;
    const paths = stringList(call.args[named ? 1 : 0]);
    if (paths) found.push({ key, method, paths, handler: call.args[call.args.length - 1], line: lineOf(call.property) });
    return true;
  });

  const prefixesOf = (key, seen) => {
    const self = own.get(key) ?? '';
    const ups = mounts.get(key);
    if (!ups || seen.size >= MAX_NEST_DEPTH || seen.has(key)) return [joinRoutePaths(self)];
    const next = new Set(seen).add(key);
    const out = [];
    for (const { parent, paths } of ups) {
      for (const outer of prefixesOf(parent, next)) for (const p of paths) out.push(joinRoutePaths(outer, p, self));
    }
    return [...new Set(out)];
  };

  const routes = [];
  for (const r of found) {
    if (!own.has(r.key) && !mounts.has(r.key) && !ROUTER_LIKE_NAME.test(r.key)) continue;
    const handler = resolveHandler(r.handler, symbols);
    const httpMethod = r.method === 'del' ? 'DELETE' : r.method.toUpperCase();
    for (const prefix of prefixesOf(r.key, new Set())) {
      for (const p of r.paths) routes.push({ framework: FRAMEWORK, method: httpMethod, path: joinRoutePaths(prefix, p), ...handler, line: r.line });
    }
  }
  return routes;
}
