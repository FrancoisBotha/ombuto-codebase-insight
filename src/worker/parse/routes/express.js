// Express route rules (CALLG-004, FR-130).
//
// Applies to a file that imports or requires `express`. Recorded:
//   - `X.METHOD(path, ...middleware, handler)` for METHOD in get, post, put,
//     delete, patch, options, head, all (stored upper case, `all` as ALL).
//     The handler is the last argument; at least a path and a handler are
//     needed, so `res.get('Content-Type')` is not a route. `path` is a string
//     literal, a template string without substitutions, or an array of them
//     (one row each); a regular expression or a variable path is skipped;
//   - `X.route(path).get(h).post(h)` chains, the path from `route()`.
// `X` must be an Express object: a variable initialised from `express()`,
// `express.Router()`, `Router()` (or the `require('express')` forms), a
// variable mounted with `use()` in this file, or an identifier named like one
// (`app`, `router`, `server`, `usersRouter`, `adminApp`, `this.app`). Other
// receivers (`axios.get('/x', config)`) are ignored.
//
// Prefixes: `P.use(path, ...args)` mounts every identifier among `args` under
// `path` on P (`P.use(router)` mounts it at P's root). A route on X gets one
// row per chain of mounts from X up to an object that is not mounted, with the
// mount paths joined in front (`api.use('/users', users)` and
// `app.use('/api', api)` turn `users.get('/:id')` into `/api/users/:id`). A
// router mounted only from another file keeps its own relative path. Mount
// cycles and chains deeper than MAX_MOUNT_DEPTH stop there.
import {
  HTTP_METHODS,
  joinRoutePaths,
  lineOf,
  memberCall,
  resolveHandler,
  stringList,
  walk,
} from './common.js';

export const FRAMEWORK = 'express';

const MAX_MOUNT_DEPTH = 8;

/** Callee text of an initialiser that creates an Express app or router. */
const CREATES_EXPRESS = /^(?:(?:express|require\((['"`])express\1\))(?:\.Router)?|Router)$/;

/** Receiver names that are taken to be an Express app or router without a visible initialiser. */
const EXPRESS_LIKE_NAME = /^(?:this\.)?[A-Za-z_$]*(?:app|App|router|Router|server|Server)$/;

/** True when the file imports or requires `express`. */
export function usesExpress(imports) {
  return imports.some((i) => i.specifier === 'express');
}

/** Receiver key (`app`, `this.router`), or null for receivers that are not a plain name or member chain. */
function receiverKey(node) {
  if (node.type === 'identifier') return node.text;
  if (node.type === 'member_expression' && /^[\w$.]+$/.test(node.text)) return node.text;
  return null;
}

/** For `X.route(path).get(h)...`, the { receiver, paths } of the `route()` call at the base of the chain. */
function routeChainBase(node) {
  let current = node;
  while (current) {
    const call = memberCall(current);
    if (!call) return null;
    const name = call.property.text;
    if (name === 'route') {
      const paths = stringList(call.args[0]);
      return paths ? { receiver: call.object, paths } : null;
    }
    if (!HTTP_METHODS.has(name)) return null;
    current = call.object;
  }
  return null;
}

/**
 * Express routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectExpressRoutes({ root, imports, symbols }) {
  if (!usesExpress(imports)) return [];
  const created = new Set();
  /** child key → [{ parent, paths }] */
  const mounts = new Map();
  const found = [];

  walk(root, (node) => {
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name');
      const value = node.childForFieldName('value');
      const callee = value?.type === 'call_expression' || value?.type === 'new_expression'
        ? value.childForFieldName(value.type === 'new_expression' ? 'constructor' : 'function')
        : null;
      if (name?.type === 'identifier' && callee && CREATES_EXPRESS.test(callee.text)) created.add(name.text);
      return true;
    }
    const call = memberCall(node);
    if (!call) return true;
    const method = call.property.text;
    const key = receiverKey(call.object);
    if (method === 'use' && key) {
      const paths = stringList(call.args[0]);
      const rest = paths ? call.args.slice(1) : call.args;
      for (const arg of rest) {
        if (arg.type !== 'identifier') continue;
        if (!mounts.has(arg.text)) mounts.set(arg.text, []);
        mounts.get(arg.text).push({ parent: key, paths: paths ?? [''] });
      }
      return true;
    }
    if (!HTTP_METHODS.has(method) || call.args.length === 0) return true;
    const chain = routeChainBase(call.object);
    if (chain) {
      const chainKey = receiverKey(chain.receiver);
      if (chainKey) found.push({ key: chainKey, method, paths: chain.paths, handler: call.args[call.args.length - 1], line: lineOf(call.property) });
      return true;
    }
    if (!key || call.args.length < 2) return true;
    const paths = stringList(call.args[0]);
    if (paths) found.push({ key, method, paths, handler: call.args[call.args.length - 1], line: lineOf(call.property) });
    return true;
  });

  const prefixesOf = (key, seen) => {
    const ups = mounts.get(key);
    if (!ups || seen.size >= MAX_MOUNT_DEPTH || seen.has(key)) return [''];
    const next = new Set(seen).add(key);
    const out = [];
    for (const { parent, paths } of ups) {
      for (const outer of prefixesOf(parent, next)) for (const p of paths) out.push(joinRoutePaths(outer, p));
    }
    return out;
  };

  const routes = [];
  for (const r of found) {
    if (!created.has(r.key) && !mounts.has(r.key) && !EXPRESS_LIKE_NAME.test(r.key)) continue;
    const handler = resolveHandler(r.handler, symbols);
    const httpMethod = r.method.toUpperCase();
    for (const prefix of prefixesOf(r.key, new Set())) {
      for (const p of r.paths) {
        routes.push({ framework: FRAMEWORK, method: httpMethod, path: joinRoutePaths(prefix, p), ...handler, line: r.line });
      }
    }
  }
  return routes;
}
