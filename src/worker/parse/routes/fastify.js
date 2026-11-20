// Fastify route rules (CALLG-004, FR-130).
//
// Applies to a file that imports `fastify`, `fastify-plugin` or an
// `@fastify/*` package, or (for plugin files that import nothing from
// Fastify) one that does not import Express and calls methods on an
// identifier named `fastify`. Recorded:
//   - `X.METHOD(path, [options], handler)` for METHOD in get, post, put,
//     delete, patch, options, head, all. The handler is the last argument,
//     or its `handler` property when the last argument is an options object.
//     Path forms as for Express (src/worker/parse/routes/express.js);
//   - `X.route({ method, url | path, handler })`, `method` a string or an
//     array of strings (one row per method).
// `X` must be a Fastify instance: a plugin's instance parameter (below), a
// variable initialised from `Fastify(...)` / `fastify(...)` /
// `require('fastify')(...)`, or an identifier named like one (`fastify`,
// `app`, `server`, `instance`).
//
// Prefixes: `X.register(plugin, { prefix: '/p' })` runs `plugin` with its
// first parameter bound to a child instance under X's prefix + `/p`. The
// plugin may be an inline function or a function declared in this file (by
// declaration or `const plugin = async (f) => …`); registrations nest. A
// named plugin registered several times is walked once per registration (one
// row per prefix); one never registered in this file is walked once with no
// prefix. Plugins from other files keep their relative paths. `fp(...)`
// (fastify-plugin) wrappers do not change prefixes and are walked as written.
import {
  HTTP_METHODS,
  isFunctionNode,
  joinRoutePaths,
  lineOf,
  memberCall,
  objectProperties,
  resolveHandler,
  stringList,
  stringValue,
  walk,
} from './common.js';
import { usesExpress } from './express.js';

export const FRAMEWORK = 'fastify';

/** Walks of named plugins, in total per file; stops registration cycles. */
const MAX_PLUGIN_WALKS = 64;

const CREATES_FASTIFY = /^(?:Fastify|fastify|require\((['"`])fastify\1\))$/;
const FASTIFY_LIKE_NAME = /^(?:this\.)?(?:fastify|[A-Za-z_$]*(?:app|App|server|Server|instance|Instance))$/;

function importsFastify(imports) {
  return imports.some((i) => i.specifier === 'fastify' || i.specifier === 'fastify-plugin' || i.specifier.startsWith('@fastify/'));
}

/** True when some call goes through an identifier named `fastify`. */
function callsOnFastifyName(root) {
  let hit = false;
  walk(root, (node) => {
    if (hit) return false;
    const call = memberCall(node);
    if (call && call.object.type === 'identifier' && call.object.text === 'fastify') hit = true;
    return !hit;
  });
  return hit;
}

/** Name of a function's first parameter, or null. */
function firstParamName(fn) {
  const params = fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter');
  if (!params) return null;
  if (params.type === 'identifier') return params.text; // `f => …`
  const first = params.namedChildren.find((c) => c.type !== 'comment');
  if (!first) return null;
  if (first.type === 'identifier') return first.text;
  const pattern = first.childForFieldName('pattern'); // TS required_parameter / optional_parameter
  return pattern?.type === 'identifier' ? pattern.text : null;
}

/** Function nodes declared by name at any level: `function p(f) {}` and `const p = (f) => {}`. */
function namedFunctions(root) {
  const byName = new Map();
  walk(root, (node) => {
    if (node.type === 'function_declaration' || node.type === 'generator_function_declaration') {
      const name = node.childForFieldName('name');
      if (name && !byName.has(name.text)) byName.set(name.text, node);
    } else if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name');
      const value = node.childForFieldName('value');
      if (name?.type === 'identifier' && isFunctionNode(value) && !byName.has(name.text)) byName.set(name.text, value);
    }
    return true;
  });
  return byName;
}

/**
 * Fastify routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectFastifyRoutes({ root, imports, symbols }) {
  if (!importsFastify(imports) && (usesExpress(imports) || !callsOnFastifyName(root))) return [];

  const functions = namedFunctions(root);
  // Named plugins registered somewhere in the file are walked per registration, not where declared.
  const registered = new Set();
  walk(root, (node) => {
    const call = memberCall(node);
    if (call && call.property.text === 'register' && call.args[0]?.type === 'identifier' && functions.has(call.args[0].text)) {
      registered.add(functions.get(call.args[0].text));
    }
    return true;
  });

  const created = new Set();
  const routes = [];
  const queue = [];

  const emit = (methods, paths, prefixes, handlerNode, line) => {
    if (!handlerNode) return;
    const handler = resolveHandler(handlerNode, symbols);
    for (const m of methods) {
      for (const prefix of prefixes) {
        for (const p of paths) routes.push({ framework: FRAMEWORK, method: m.toUpperCase(), path: joinRoutePaths(prefix, p), ...handler, line });
      }
    }
  };

  /** Walks `start` with `env` (instance name → prefixes). */
  const visitScope = (start, env) => {
    const prefixesOf = (key) => env.get(key) ?? [''];
    const isInstance = (key) => env.has(key) || created.has(key) || FASTIFY_LIKE_NAME.test(key);
    walk(start, (node) => {
      if (node !== start && registered.has(node)) return false;
      if (node.type === 'variable_declarator') {
        const name = node.childForFieldName('name');
        const value = node.childForFieldName('value');
        const callee = value?.type === 'call_expression' ? value.childForFieldName('function') : null;
        if (name?.type === 'identifier' && callee && CREATES_FASTIFY.test(callee.text)) created.add(name.text);
        return true;
      }
      const call = memberCall(node);
      if (!call) return true;
      const key = call.object.type === 'identifier' || call.object.type === 'this' || call.object.type === 'member_expression' ? call.object.text : null;
      if (!key || !isInstance(key)) return true;
      const method = call.property.text;

      if (method === 'register' && call.args.length > 0) {
        const prefix = stringValue(objectProperties(call.args[1]).get('prefix')) ?? '';
        const childPrefixes = prefixesOf(key).map((p) => joinRoutePaths(p, prefix));
        const plugin = call.args[0];
        const target = isFunctionNode(plugin) ? plugin : plugin.type === 'identifier' ? functions.get(plugin.text) : null;
        if (!target) return true;
        if (target === plugin) {
          // Inline plugin: walk its body now with the child instance bound; skip it in this walk.
          const param = firstParamName(plugin);
          const body = plugin.childForFieldName('body');
          if (body) visitScope(body, new Map([...env, ...(param ? [[param, childPrefixes]] : [])]));
          for (const other of call.args.slice(1)) visitScope(other, env);
          return false;
        }
        queue.push({ fn: target, prefixes: childPrefixes });
        return true;
      }

      if (method === 'route' && call.args[0]?.type === 'object') {
        const props = objectProperties(call.args[0]);
        const methods = stringList(props.get('method'));
        const paths = stringList(props.get('url') ?? props.get('path'));
        if (methods && paths) emit(methods, paths, prefixesOf(key), props.get('handler'), lineOf(call.property));
        return true;
      }

      if (HTTP_METHODS.has(method) && call.args.length >= 2) {
        const paths = stringList(call.args[0]);
        if (!paths) return true;
        const last = call.args[call.args.length - 1];
        const handlerNode = last.type === 'object' ? objectProperties(last).get('handler') : last;
        emit([method], paths, prefixesOf(key), handlerNode, lineOf(call.property));
      }
      return true;
    });
  };

  const walkPlugin = (fn, prefixes) => {
    const param = firstParamName(fn);
    const body = fn.childForFieldName('body');
    if (body) visitScope(body, new Map(param ? [[param, prefixes]] : []));
  };

  visitScope(root, new Map());
  const walked = new Set();
  for (let walks = 0; queue.length > 0 && walks < MAX_PLUGIN_WALKS; walks++) {
    const { fn, prefixes } = queue.shift();
    walked.add(fn);
    walkPlugin(fn, prefixes);
  }
  // A registered plugin whose registration was never reached (inside an unwalked scope) still has routes.
  for (const fn of registered) if (!walked.has(fn)) walkPlugin(fn, ['']);
  return routes;
}
