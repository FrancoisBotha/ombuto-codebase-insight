// Rust axum route rules (FLOW-009, FR-171).
//
// Applies to a Rust file that uses `axum` (a `use axum::...` or `extern crate
// axum`). A router is a method-call chain such as
//   Router::new().route("/", get(list).post(create)).nest("/api", api)
// whose base is `Router::new()` (any path ending in `Router::new`, with or
// without turbofish), or a chain with route / nest / merge steps on another
// router. Recorded: each `.route(path, method_router)` step, one row per
// method in the method router: `get(h)`, `axum::routing::post(h)` and the
// chained `.put(h)` / `.delete(h)` / ... (any → ALL; `*_service` variants
// too), and `.route_service(path, svc)` as ALL. The handler is the method's
// argument: a function (or `Type::method`) declared in the file gets its
// symbol; a closure or a name from elsewhere keeps its text. The line is the
// method function's (get / post / ...).
//
// Prefixes: a router is named by where its chain sits: `let api = ...` (or
// `api = ...`) names it `api`, a chain that a function returns (its tail
// expression or a `return`) names it `fn()`; any other chain is anonymous.
// `.nest(path, X)` mounts X (a name, a call `f()` of a router function, or
// an inline chain) under path; `.merge(X)` mounts it at the root; a chain
// built on another router (`api.route(...)`) mounts that router at the root.
// A route gets one row per chain of mounts up to a router that is not
// mounted, with the paths joined. A router mounted from another file keeps
// its own relative paths. Cycles and chains deeper than MAX_MOUNT_DEPTH stop.
import { findHandlerSymbol, handlerSourceText, joinRoutePaths, lineOf, namedChildren, walk } from './common.js';

export const FRAMEWORK = 'axum';

const MAX_MOUNT_DEPTH = 8;

const METHOD_FNS = new Map([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['delete', 'DELETE'],
  ['patch', 'PATCH'],
  ['head', 'HEAD'],
  ['options', 'OPTIONS'],
  ['trace', 'TRACE'],
  ['any', 'ALL'],
]);

const ROUTER_STEPS = new Set(['route', 'route_service', 'nest', 'nest_service', 'merge']);

/** `Router::new`, `axum::Router::new`, `Router::<State>::new`. */
const ROUTER_NEW = /(?:^|::)Router(?:::<.*>)?::new$/s;

/** Value of a Rust string literal without escapes (plain or raw); null for anything else. */
function rustString(node) {
  if (node?.type !== 'string_literal' && node?.type !== 'raw_string_literal') return null;
  if (node.namedChildren.some((c) => c.type === 'escape_sequence')) return null;
  return node.namedChildren
    .filter((c) => c.type === 'string_content')
    .map((c) => c.text)
    .join('');
}

/** Name of a method-router function (`get`, `routing::post`, `get_service`) as an HTTP method, or null. */
function methodOf(name) {
  if (!name) return null;
  const base = name.endsWith('_service') ? name.slice(0, -'_service'.length) : name;
  return METHOD_FNS.get(base) ?? null;
}

/**
 * A method-call chain `base.a(..).b(..)` as { base, steps: [{ name, nameNode, args }] }
 * in source order; steps is empty when `node` is not a method call.
 */
function unwind(node) {
  const steps = [];
  let current = node;
  while (current?.type === 'call_expression') {
    const fn = current.childForFieldName('function');
    if (fn?.type !== 'field_expression') break;
    const field = fn.childForFieldName('field');
    const value = fn.childForFieldName('value');
    if (!field || !value) break;
    steps.push({ name: field.text, nameNode: field, args: namedChildren(current.childForFieldName('arguments')) });
    current = value;
  }
  return { base: current, steps: steps.reverse() };
}

/** Last path segment of a plain call's function (`get`, `axum::routing::get` → `get`), with its node; null otherwise. */
function plainCallName(call) {
  if (call?.type !== 'call_expression') return null;
  const fn = call.childForFieldName('function');
  if (fn?.type === 'identifier') return { name: fn.text, nameNode: fn };
  if (fn?.type === 'scoped_identifier') {
    const name = fn.childForFieldName('name');
    return name ? { name: name.text, nameNode: name } : null;
  }
  return null;
}

/** Methods of a method router (`get(a).post(b)`) as [{ method, handler, nameNode }]. */
function methodRouter(node) {
  const { base, steps } = unwind(node);
  const out = [];
  const head = plainCallName(base);
  const headMethod = methodOf(head?.name);
  if (!headMethod) return out;
  const headArgs = namedChildren(base.childForFieldName('arguments'));
  if (headArgs.length > 0) out.push({ method: headMethod, handler: headArgs[0], nameNode: head.nameNode });
  for (const s of steps) {
    const method = methodOf(s.name);
    if (method && s.args.length > 0) out.push({ method, handler: s.args[0], nameNode: s.nameNode });
  }
  return out;
}

/** The handler's symbol and text: `name` → function `name`; `Type::method` / `module::name` → that function. */
function resolveRustHandler(node, symbols) {
  const handlerText = handlerSourceText(node.text);
  let index = null;
  if (node.type === 'identifier') {
    index = findHandlerSymbol(symbols, (s) => s.kind === 'function' && s.name === node.text);
  } else if (node.type === 'scoped_identifier') {
    const parts = node.text.replace(/\s+/g, '').split('::');
    const name = parts.at(-1);
    const owner = parts.at(-2);
    index = findHandlerSymbol(symbols, (s) => s.qualifiedName === `${owner}.${name}`);
    if (index === null) index = findHandlerSymbol(symbols, (s) => s.kind === 'function' && s.name === name);
  }
  return { handlerSymbolIndex: index, handlerText };
}

/** Name of the function whose result `node` is (tail expression or return), or null. */
function returningFunction(node) {
  const p = node.parent;
  if (p?.type === 'return_expression') {
    for (let up = p.parent; up; up = up.parent) {
      if (up.type === 'function_item') return up.childForFieldName('name')?.text ?? null;
      if (up.type === 'closure_expression') return null;
    }
    return null;
  }
  if (p?.type === 'block' && namedChildren(p).at(-1)?.id === node.id && p.parent?.type === 'function_item') {
    return p.parent.childForFieldName('name')?.text ?? null;
  }
  return null;
}

/** Name bound by a `let` pattern (`api`, `mut app`), or null. */
function patternName(pattern) {
  if (pattern?.type === 'identifier') return pattern.text;
  if (pattern?.type === 'mut_pattern') return namedChildren(pattern).find((c) => c.type === 'identifier')?.text ?? null;
  return null;
}

const nodeKey = (node) => `${node.startIndex}:${node.endIndex}`;

/**
 * axum routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectAxumRoutes({ root, imports, symbols }) {
  if (!imports.some((i) => i.specifier === 'axum' || i.specifier.startsWith('axum::'))) return [];

  // 1. Router chains (outermost method calls whose base is Router::new() or that have router steps), with their ids.
  const chains = [];
  walk(root, (node) => {
    if (node.type !== 'call_expression') return true;
    const parent = node.parent;
    if (parent?.type === 'field_expression' && parent.childForFieldName('value')?.id === node.id) return true;
    const { base, steps } = unwind(node);
    const baseFn = base?.type === 'call_expression' ? base.childForFieldName('function') : null;
    const fromNew = Boolean(baseFn) && ROUTER_NEW.test(baseFn.text.replace(/\s+/g, ''));
    if (!fromNew && !steps.some((s) => ROUTER_STEPS.has(s.name))) return true;
    let id = `#${nodeKey(node)}`;
    const letName = parent?.type === 'let_declaration' ? patternName(parent.childForFieldName('pattern')) : null;
    if (letName) {
      id = letName;
    } else if (parent?.type === 'assignment_expression' && parent.childForFieldName('left')?.type === 'identifier') {
      id = parent.childForFieldName('left').text;
    } else {
      const fn = returningFunction(node);
      if (fn) id = `${fn}()`;
    }
    chains.push({ node, id, base: fromNew ? null : base, steps });
    return true;
  });
  const chainIds = new Map(chains.map((c) => [nodeKey(c.node), c.id]));

  /** Router id of an expression used as a router (a name, a router function call, an inline chain); null otherwise. */
  const routerIdOf = (node) => {
    if (!node) return null;
    if (chainIds.has(nodeKey(node))) return chainIds.get(nodeKey(node));
    if (node.type === 'identifier') return node.text;
    const call = plainCallName(node);
    if (call && node.childForFieldName('function')?.type === 'identifier') return `${call.name}()`;
    return null;
  };

  // 2. Mounts and routes.
  /** child id → [{ parent, path }] */
  const mounts = new Map();
  const mount = (child, parent, path) => {
    // `r = r.route(...)` extends r: not a mount of r into itself.
    if (!child || child === parent) return;
    if (!mounts.has(child)) mounts.set(child, []);
    mounts.get(child).push({ parent, path });
  };
  const found = [];
  for (const c of chains) {
    if (c.base) mount(routerIdOf(c.base), c.id, '');
    for (const s of c.steps) {
      if (s.name === 'nest' && s.args.length >= 2) {
        const path = rustString(s.args[0]);
        if (path !== null) mount(routerIdOf(s.args[1]), c.id, path);
      } else if (s.name === 'merge' && s.args.length >= 1) {
        mount(routerIdOf(s.args[0]), c.id, '');
      } else if (s.name === 'route' && s.args.length >= 2) {
        const path = rustString(s.args[0]);
        if (path === null) continue;
        for (const m of methodRouter(s.args[1])) found.push({ id: c.id, method: m.method, path, handler: m.handler, line: lineOf(m.nameNode) });
      } else if (s.name === 'route_service' && s.args.length >= 2) {
        const path = rustString(s.args[0]);
        if (path !== null) found.push({ id: c.id, method: 'ALL', path, handler: s.args[1], line: lineOf(s.nameNode) });
      }
    }
  }

  const prefixesOf = (id, seen) => {
    const ups = mounts.get(id);
    if (!ups || seen.size >= MAX_MOUNT_DEPTH || seen.has(id)) return [''];
    const next = new Set(seen).add(id);
    const out = [];
    for (const { parent, path } of ups) for (const p of prefixesOf(parent, next)) out.push(joinRoutePaths(p, path));
    return [...new Set(out)];
  };

  const routes = [];
  for (const r of found) {
    const handler = resolveRustHandler(r.handler, symbols);
    for (const prefix of prefixesOf(r.id, new Set())) {
      routes.push({ framework: FRAMEWORK, method: r.method, path: joinRoutePaths(prefix, r.path), ...handler, line: r.line });
    }
  }
  return routes;
}
