// Rails route rules, part 1 (RAILS-003, epic 31 §3 Routes, FR-185 part), for
// Ruby.
//
// Applies only to config/routes.rb of a detected Rails app root (`railsAppRoots`,
// from src/worker/transform/imports/railsApps.js, which Extract files runs
// over the commit's tree before parsing; see isRailsRoutesFile). Only the
// `<X>.routes.draw do … end` blocks are read; nothing is evaluated. The static
// DSL read here:
//   get / post / put / patch / delete "path", to: "ctrl#action"
//   get "path" => "ctrl#action"            (also `:to =>` and `{ to: … }`)
//   get "path", controller: :ctrl, action: :act
//   get "ctrl/act"                         (Rails' match shorthand → ctrl#act)
//   get :act / get "act"                   (action from the path; controller
//                                           from an enclosing scope controller:)
//   match "path", to: "ctrl#action", via: :get | [:get, :post] | :all
//   root "ctrl#action" / root to: … / root controller: …, action: …
//   namespace :admin [, path:, module:, as:] do … end
//                         path /admin, controller module admin/, name prefix admin_
//   scope "/path" | path: / module: / as: / controller: do … end
//   controller :ctrl do … end              (a scope with controller: ctrl)
//   constraints … do / defaults … do       (transparent)
// One route per verb (`match … via: [:get, :post]` is two rows; `via: :all`
// is ALL). Paths have the scope paths applied, one leading slash, no
// trailing slash and no `(.:format)` suffix; dynamic segments stay as written
// (`/users/:id/card`). handlerText is `controller#action` with the controller
// module applied (`admin/users#index`; a controller written with a leading
// slash ignores the module), or the source text of a Rack endpoint given to
// `to:` (`HealthCheck`, `redirect("/x")`). handlerSymbolIndex is always null:
// the action is in another file (Transform resolves it, epic 31 §3). Each
// route also carries its route `name` (Rails' prefix: `admin_stats`,
// `legacy_orders`, `root`), or null when none is derived.
//
// Dynamic routes are skipped and counted, one skip per route call
// (get / post / put / patch / delete / match / root / resources / resource /
// mount) with the reason:
//   loop         under `.each` / `.map` / `.times` / … blocks or for / while / until
//   conditional  under if / unless / case / `?:` or an if / unless modifier
//                (ENV checks, Rails.env, feature flags)
//   variable     a path, handler, controller, action, via or scope value that
//                is not a literal (a variable, an interpolated string, a splat)
//   unreadable   a static call this part cannot turn into a route (match with
//                no via:, no controller for the action)
// Not read yet (RAILS part 2, epic 31 §13 step 5, no rows and no skips):
// resources / resource and everything inside them (member, collection,
// nesting, shallow), concern / concerns, mount and draw (config/routes/*.rb).
import { handlerSourceText, joinRoutePaths, lineOf, namedChildren, walk } from './common.js';

export const FRAMEWORK = 'rails';

const ROUTES_FILE = 'config/routes.rb';

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete']);

/** Calls that declare routes, counted when skipped. */
const ROUTE_CALLS = new Set([...VERBS, 'match', 'root', 'resources', 'resource', 'mount']);

/** Read in RAILS part 2; ignored (with their blocks) here. */
const LATER = new Set(['resources', 'resource', 'member', 'collection', 'nested', 'new', 'concern', 'concerns', 'shallow', 'mount', 'draw', 'direct', 'resolve']);

/** Blocks that only add request constraints or defaults: routes inside keep the enclosing scope. */
const TRANSPARENT = new Set(['constraints', 'defaults']);

const LOOP_METHODS = new Set([
  'each',
  'each_with_index',
  'each_with_object',
  'each_pair',
  'each_key',
  'each_value',
  'each_slice',
  'map',
  'flat_map',
  'collect',
  'times',
  'upto',
  'downto',
  'step',
  'loop',
]);

const LOOP_NODES = new Set(['for', 'while', 'until', 'while_modifier', 'until_modifier']);
const CONDITIONAL_NODES = new Set(['if', 'unless', 'case', 'case_match', 'conditional', 'if_modifier', 'unless_modifier']);
/** Statement wrappers read through. */
const TRANSPARENT_NODES = new Set(['begin', 'parenthesized_statements', 'body_statement', 'block_body']);

/** Option keys that are never a `'path' => 'ctrl#action'` pair when written `:key =>`. */
const OPTION_KEYS = new Set([
  'to',
  'controller',
  'action',
  'as',
  'via',
  'on',
  'path',
  'module',
  'constraints',
  'defaults',
  'format',
  'anchor',
  'shallow',
  'only',
  'except',
  'param',
]);

const STRING_TYPES = new Set(['string', 'simple_symbol', 'delimited_symbol', 'hash_key_symbol', 'bare_string', 'bare_symbol']);

/** Rails' match shorthand path: `ctrl/act`, `/a/b/act` (to: from the path). */
const SHORTHAND = /^\/?[-\w]+\/[-\w/]+$/;
const SIMPLE_SEGMENT = /^[-\w]+$/;

/** The routes file of an app root ('' is the repo root). */
export function railsRoutesPath(appRoot) {
  return appRoot === '' ? ROUTES_FILE : `${appRoot}/${ROUTES_FILE}`;
}

/** True when `path` is the config/routes.rb of one of the detected Rails app roots. */
export function isRailsRoutesFile(path, railsAppRoots) {
  if (!Array.isArray(railsAppRoots)) return false;
  return railsAppRoots.some((root) => path === railsRoutesPath(root));
}

/** Value of a literal string or symbol (no interpolation), or null. */
function literal(node) {
  if (!node || !STRING_TYPES.has(node.type)) return null;
  if (node.type === 'simple_symbol') return node.text.slice(1);
  if (node.type === 'hash_key_symbol') return node.text;
  const parts = node.namedChildren;
  if (parts.some((c) => c.type !== 'string_content' && c.type !== 'escape_sequence')) return null;
  return parts.map((c) => c.text).join('');
}

/** A literal or a literal list (`[:get, :post]`, `%i[get post]`, `%w[a b]`) as strings, or null. */
function literalList(node) {
  if (!node) return null;
  if (node.type === 'array' || node.type === 'symbol_array' || node.type === 'string_array') {
    const items = namedChildren(node).map(literal);
    return items.length > 0 && items.every((s) => s !== null) ? items : null;
  }
  const one = literal(node);
  return one === null ? null : [one];
}

/** A call's positional arguments, options and `'path' => 'ctrl#action'` pairs. */
function callArgs(call) {
  const positional = [];
  const options = new Map();
  const pathPairs = [];
  let splat = false;
  const addPair = (pair) => {
    const key = pair.childForFieldName('key');
    const value = pair.childForFieldName('value');
    if (!key || !value) return;
    if (key.type === 'hash_key_symbol') options.set(key.text, value);
    else if (key.type === 'simple_symbol' && OPTION_KEYS.has(key.text.slice(1))) options.set(key.text.slice(1), value);
    else pathPairs.push({ key, value });
  };
  for (const arg of namedChildren(call.childForFieldName('arguments'))) {
    if (arg.type === 'pair') addPair(arg);
    else if (arg.type === 'hash') namedChildren(arg).forEach((p) => (p.type === 'pair' ? addPair(p) : (splat = true)));
    else if (arg.type === 'splat_argument' || arg.type === 'hash_splat_argument' || arg.type === 'block_argument') splat = true;
    else positional.push(arg);
  }
  return { positional, options, pathPairs, splat };
}

/** Thrown inside a route call to skip it with a reason. */
class Skip {
  constructor(reason) {
    this.reason = reason;
  }
}

/** An option's literal value; undefined when absent; throws Skip('variable') when not a literal. */
function optionValue(options, key) {
  if (!options.has(key)) return undefined;
  const value = literal(options.get(key));
  if (value === null) throw new Skip('variable');
  return value;
}

/** `controller` with the scope's controller module applied (a leading slash opts out). */
function qualify(controller, module) {
  if (controller.startsWith('/')) return controller.slice(1);
  return module ? `${module}/${controller}` : controller;
}

/** Route name from prefixes and a final part; null when nothing is left. */
function routeName(prefixes, last) {
  const parts = [...prefixes, last].filter((p) => p !== null && p !== undefined && p !== '');
  return parts.length > 0 ? parts.join('_').replace(/-/g, '_') : null;
}

/** Name Rails derives from a route's own path when no `as:` is given; undefined when it has none. */
function derivedName(pathText) {
  const segments = pathText.split('/').filter((s) => s !== '');
  if (segments.length === 0) return '';
  return segments.every((s) => SIMPLE_SEGMENT.test(s)) ? segments.join('_') : undefined;
}

/**
 * The route rows of one verb / match / root call in `scope`.
 *
 * @returns {Array<object>}
 */
function routesOfCall(call, method, scope) {
  const { positional, options, pathPairs, splat } = callArgs(call);
  if (splat) throw new Skip('variable');
  const isRoot = method === 'root';

  // Path and `to:`.
  let pathNode = null;
  let toNode = options.get('to') ?? null;
  if (isRoot) {
    if (positional[0]) toNode = positional[0];
  } else if (pathPairs.length > 0) {
    if (pathPairs.length > 1 || positional.length > 0) throw new Skip('unreadable');
    pathNode = pathPairs[0].key;
    toNode = pathPairs[0].value;
  } else {
    pathNode = positional[0] ?? null;
    if (!pathNode) throw new Skip('unreadable');
  }
  const pathText = pathNode ? literal(pathNode) : '';
  if (pathText === null) throw new Skip('variable');
  const ownPath = pathText.replace(/\(\.:format\)$/, '');

  // Verbs.
  let methods;
  if (method === 'match') {
    if (!options.has('via')) throw new Skip('unreadable');
    const via = literalList(options.get('via'));
    if (via === null) throw new Skip('variable');
    methods = via.map((v) => (v.toLowerCase() === 'all' ? 'ALL' : v.toUpperCase()));
  } else {
    methods = [isRoot ? 'GET' : method.toUpperCase()];
  }

  // Handler.
  let handlerText;
  const controllerOpt = optionValue(options, 'controller');
  const actionOpt = optionValue(options, 'action');
  if (toNode) {
    if (STRING_TYPES.has(toNode.type)) {
      const to = literal(toNode);
      if (to === null) throw new Skip('variable');
      const hash = to.indexOf('#');
      if (hash === -1) throw new Skip('unreadable');
      const controller = to.slice(0, hash) || controllerOpt || scope.controller;
      const action = to.slice(hash + 1) || actionOpt;
      if (!controller || !action) throw new Skip('unreadable');
      handlerText = `${qualify(controller, scope.module)}#${action}`;
    } else if (toNode.type === 'identifier') {
      throw new Skip('variable');
    } else {
      handlerText = handlerSourceText(toNode.text); // a Rack endpoint
    }
  } else {
    let controller = controllerOpt;
    let action = actionOpt;
    if (controller === undefined && action === undefined && SHORTHAND.test(ownPath)) {
      const short = ownPath.replace(/^\//, '');
      const slash = short.lastIndexOf('/');
      controller = short.slice(0, slash);
      action = short.slice(slash + 1);
    }
    controller = controller ?? scope.controller;
    if (action === undefined) action = isRoot ? 'index' : SIMPLE_SEGMENT.test(ownPath) ? ownPath : undefined;
    if (!controller || !action) throw new Skip('unreadable');
    handlerText = `${qualify(controller, scope.module)}#${action.replace(/-/g, '_')}`;
  }

  // Name.
  const as = optionValue(options, 'as');
  let name;
  if (as !== undefined) name = routeName(scope.as, as);
  else if (isRoot) name = routeName(scope.as, 'root');
  else {
    const own = derivedName(ownPath);
    name = own === undefined ? null : routeName(scope.as, own);
  }

  const path = joinRoutePaths(...scope.path, ownPath);
  const line = lineOf(call);
  return methods.map((m) => ({ framework: FRAMEWORK, method: m, path, handlerSymbolIndex: null, handlerText, line, name }));
}

/** The scope inside `namespace` / `scope` / `controller` blocks; throws Skip('variable') on a computed value. */
function innerScope(call, method, scope) {
  const { positional, options, splat } = callArgs(call);
  if (splat) throw new Skip('variable');
  const first = positional[0] ? literal(positional[0]) : undefined;
  if (first === null) throw new Skip('variable');
  const path = optionValue(options, 'path');
  const module = optionValue(options, 'module');
  const as = optionValue(options, 'as');
  const controller = optionValue(options, 'controller');
  const nest = (parent, child) => (parent ? `${parent}/${child}` : child);
  if (method === 'namespace') {
    if (!first) throw new Skip('unreadable');
    return {
      path: [...scope.path, path ?? first],
      module: nest(scope.module, module ?? first),
      as: [...scope.as, as ?? first],
      controller: scope.controller,
    };
  }
  if (method === 'controller') {
    if (!first) throw new Skip('unreadable');
    return { ...scope, path: path === undefined ? scope.path : [...scope.path, path], controller: first };
  }
  // scope: positional path, then path: / module: / as: / controller:.
  const paths = [...scope.path];
  if (first) paths.push(first);
  if (path !== undefined) paths.push(path);
  return {
    path: paths,
    module: module === undefined ? scope.module : nest(scope.module, module),
    as: as === undefined ? scope.as : [...scope.as, as],
    controller: controller ?? scope.controller,
  };
}

/** One skip per route call under `node` (itself included). */
function skipUnder(node, reason, out) {
  walk(node, (n) => {
    if (n.type === 'call' && !n.childForFieldName('receiver') && ROUTE_CALLS.has(n.childForFieldName('method')?.text)) {
      out.skipped.push(skipOf(n, reason));
    }
  });
}

function skipOf(call, reason) {
  return { framework: FRAMEWORK, reason, line: lineOf(call), text: handlerSourceText(call.text.split('\n')[0].trim()) };
}

/** Reads the statements of a block's body. */
function readBlock(call, scope, out) {
  const block = call.childForFieldName('block');
  const body = block?.childForFieldName('body');
  if (body) readStatements(body, scope, out);
}

function readStatements(container, scope, out) {
  for (const node of namedChildren(container)) readStatement(node, scope, out);
}

function readStatement(node, scope, out) {
  if (LOOP_NODES.has(node.type)) return skipUnder(node, 'loop', out);
  if (CONDITIONAL_NODES.has(node.type)) return skipUnder(node, 'conditional', out);
  if (TRANSPARENT_NODES.has(node.type)) return readStatements(node, scope, out);
  if (node.type !== 'call') return undefined; // assignments, comments, …
  const method = node.childForFieldName('method')?.text;
  const hasBlock = Boolean(node.childForFieldName('block'));
  if (hasBlock && LOOP_METHODS.has(method)) return skipUnder(node, 'loop', out);
  if (node.childForFieldName('receiver')) return undefined;
  try {
    if (VERBS.has(method) || method === 'match' || method === 'root') {
      out.routes.push(...routesOfCall(node, method, scope));
    } else if (method === 'namespace' || method === 'scope' || method === 'controller') {
      if (hasBlock) readBlock(node, innerScope(node, method, scope), out);
    } else if (LATER.has(method)) {
      // RAILS part 2.
    } else if (hasBlock) {
      // constraints / defaults, and wrappers such as devise_scope / authenticate: same scope.
      if (TRANSPARENT.has(method) || !ROUTE_CALLS.has(method)) readBlock(node, scope, out);
    }
  } catch (err) {
    if (!(err instanceof Skip)) throw err;
    // The call itself for a route call; for a namespace / scope, the routes under it.
    skipUnder(node, err.reason, out);
  }
  return undefined;
}

/** True for `X.routes.draw do … end` (Rails.application.routes, Shop::Application.routes). */
function isDrawBlock(node) {
  if (node.type !== 'call' || node.childForFieldName('method')?.text !== 'draw' || !node.childForFieldName('block')) return false;
  const receiver = node.childForFieldName('receiver');
  return receiver?.type === 'call' && receiver.childForFieldName('method')?.text === 'routes';
}

/**
 * Routes and skipped dynamic routes of a routes.rb tree, in source order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {{routes: Array<{framework: string, method: string, path: string, handlerSymbolIndex: null, handlerText: string, line: number, name: string|null}>,
 *            skipped: Array<{framework: string, reason: string, line: number, text: string}>}}
 */
export function parseRailsRoutes(root) {
  const out = { routes: [], skipped: [] };
  const top = { path: [], module: null, as: [], controller: null };
  walk(root, (n) => {
    if (!isDrawBlock(n)) return true;
    readBlock(n, top, out);
    return false;
  });
  out.skipped.sort((a, b) => a.line - b.line);
  return out;
}

/**
 * The route rule: config/routes.rb of a detected Rails app only.
 *
 * @param {{root: object, paths?: string[], railsAppRoots?: string[]}} args
 */
export function detectRailsRoutes({ root, paths = [], railsAppRoots }) {
  if (!paths.some((p) => isRailsRoutesFile(p, railsAppRoots))) return { routes: [], skipped: [] };
  return parseRailsRoutes(root);
}
