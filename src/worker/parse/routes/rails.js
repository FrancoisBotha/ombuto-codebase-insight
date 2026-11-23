// Rails route rules (RAILS-003 part 1, RAILS-004 part 2; epic 31 §3 Routes,
// FR-185), for Ruby.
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
// and (part 2, RAILS-004):
//   resources :photos [, :videos]          the 7 default actions (index, create,
//                                          new, edit, show, update as PATCH and
//                                          PUT, destroy), with only: / except:,
//                                          controller:, path:, as:, param:, module:
//   resource :account                      the 6 singular ones (no :id, plural
//                                          controller accounts#…)
//   nesting                                resources in a resources block nest under
//                                          /users/:user_id (name prefix user_); a verb
//                                          in a resources block is nested too, in a
//                                          resource block it is a member route
//   member / collection / new do … end     and on: :member / :collection / :new
//                                          (/users/:id/activate → activate_user,
//                                          /users/search → search_users)
//   shallow: true / shallow do … end       member routes of nested resources drop
//                                          the parents (/tasks/:id); the namespace
//                                          (shallow_path / shallow_prefix) is kept
//   concern :name do … end                 read where used: concerns: :name on
//   concerns :name                         resources, or a concerns call
//   draw :name / draw "a/b"                config/routes/<name>.rb of the same app
//                                          root, read with the surrounding scope
//                                          (`parseFile`); its routes and skips carry
//                                          the line of the draw call
//   mount Engine => "/x" / mount E, at:    one ALL route whose handlerText is the
//                                          mounted app as written (an external
//                                          label: ReportsEngine::Engine); named from
//                                          as: or the constant (reports_engine)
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
//   unreadable   a static call this rule cannot turn into a route (match with
//                no via:, no controller for the action, on: outside a resource,
//                mount with no mount point, an unknown concern, a draw file that
//                is missing, unparsable or drawn in a cycle)
// `direct` and `resolve` declare URL helpers, not routes, and are ignored.
import { handlerSourceText, joinRoutePaths, lineOf, namedChildren, walk } from './common.js';

export const FRAMEWORK = 'rails';

const ROUTES_FILE = 'config/routes.rb';

const VERBS = new Set(['get', 'post', 'put', 'patch', 'delete']);

/** Calls that declare routes, counted when skipped. */
const ROUTE_CALLS = new Set([...VERBS, 'match', 'root', 'resources', 'resource', 'mount']);

/** URL helper declarations: no routes, blocks not read. */
const IGNORED = new Set(['direct', 'resolve']);

/** Blocks that put their routes on a resource's member, collection or new path. */
const RESOURCE_LEVELS = new Set(['member', 'collection', 'new']);

/** Default actions in Rails' declaration order (index … destroy; update is PATCH and PUT). */
const PLURAL_ACTIONS = ['index', 'create', 'new', 'edit', 'show', 'update', 'destroy'];
const SINGULAR_ACTIONS = ['new', 'edit', 'show', 'update', 'destroy', 'create'];

const IRREGULAR = new Map([
  ['person', 'people'],
  ['man', 'men'],
  ['woman', 'women'],
  ['child', 'children'],
  ['mouse', 'mice'],
  ['tooth', 'teeth'],
  ['foot', 'feet'],
]);
const IRREGULAR_PLURALS = new Map([...IRREGULAR].map(([s, p]) => [p, s]));
const UNCOUNTABLE = new Set(['equipment', 'information', 'rice', 'money', 'species', 'series', 'fish', 'sheep', 'jeans', 'police', 'news', 'metadata', 'data']);

/** Singular of a resource name (Rails' main inflection rules, enough for route names and params). */
function singularize(word) {
  const lower = word.toLowerCase();
  if (UNCOUNTABLE.has(lower)) return word;
  if (IRREGULAR_PLURALS.has(lower)) return IRREGULAR_PLURALS.get(lower);
  if (/ss$/.test(word)) return word;
  if (/([^aeiouy]|qu)ies$/.test(word)) return word.replace(/ies$/, 'y');
  if (/(x|ch|ss|sh|zz)es$/.test(word) || /(alias|status|bus)es$/.test(word)) return word.slice(0, -2);
  if (/s$/.test(word)) return word.slice(0, -1);
  return word;
}

/** Plural of a resource name (the controller of a singular `resource`). */
function pluralize(word) {
  const lower = word.toLowerCase();
  if (UNCOUNTABLE.has(lower)) return word;
  if (IRREGULAR.has(lower)) return IRREGULAR.get(lower);
  if (/([^aeiouy]|qu)y$/.test(word)) return word.replace(/y$/, 'ies');
  if (/(x|ch|ss|sh|zz|s)$/.test(word)) return `${word}es`;
  return `${word}s`;
}

/** `ReportsEngine` → `reports_engine`. */
function underscore(text) {
  return text
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .replace(/([a-z\d])([A-Z])/g, '$1_$2')
    .toLowerCase();
}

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
  'at',
  'concerns',
  'shallow_path',
  'shallow_prefix',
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
    return items.every((s) => s !== null) ? items : null;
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

/**
 * Route name of `prefix` (an action or as: name, or null for a canonical
 * action) in `scope`: on a resource's member / collection / new path the
 * prefix comes first (activate_user, search_users, new_admin_user), elsewhere
 * last (admin_stats, user_posts).
 */
function nameFor(scope, prefix) {
  if (scope.nameTail === undefined) return routeName(scope.as, prefix);
  return routeName([prefix, ...scope.nameHead, ...scope.as], scope.nameTail);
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
    if (via.length === 0) throw new Skip('unreadable');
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
  if (as !== undefined) name = nameFor(scope, as);
  else if (isRoot) name = routeName(scope.as, 'root');
  else {
    const own = derivedName(ownPath);
    name = own === undefined ? null : nameFor(scope, own);
  }

  const path = joinRoutePaths(...scope.path, ownPath);
  const line = lineOf(call);
  return methods.map((m) => ({ framework: FRAMEWORK, method: m, path, handlerSymbolIndex: null, handlerText, line, name }));
}

const nest = (parent, child) => (parent ? `${parent}/${child}` : child);

/** A `true` / `false` option; undefined when absent; throws Skip('variable') for anything else. */
function boolOption(options, key) {
  if (!options.has(key)) return undefined;
  const type = options.get(key).type;
  if (type === 'true') return true;
  if (type === 'false' || type === 'nil') return false;
  throw new Skip('variable');
}

/** A literal list option (`only: [:index, :show]`, `only: :index`); undefined when absent. */
function listOption(options, key) {
  if (!options.has(key)) return undefined;
  const list = literalList(options.get(key));
  if (list === null) throw new Skip('variable');
  return list;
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
  const shallowPath = optionValue(options, 'shallow_path');
  const shallowPrefix = optionValue(options, 'shallow_prefix');
  const shallow = boolOption(options, 'shallow') ?? scope.shallow;
  if (method === 'namespace') {
    if (!first) throw new Skip('unreadable');
    return {
      ...scope,
      path: [...scope.path, path ?? first],
      shallowPath: [...scope.shallowPath, shallowPath ?? path ?? first],
      module: nest(scope.module, module ?? first),
      as: [...scope.as, as ?? first],
      shallowAs: [...scope.shallowAs, shallowPrefix ?? as ?? first],
      shallow,
    };
  }
  if (method === 'controller') {
    if (!first) throw new Skip('unreadable');
    return { ...scope, path: path === undefined ? scope.path : [...scope.path, path], controller: first };
  }
  // scope: positional path, then path: / module: / as: / controller: (and shallow_path: / shallow_prefix:).
  const paths = [...scope.path];
  if (first) paths.push(first);
  if (path !== undefined) paths.push(path);
  return {
    ...scope,
    path: paths,
    shallowPath: shallowPath === undefined ? scope.shallowPath : [...scope.shallowPath, shallowPath],
    module: module === undefined ? scope.module : nest(scope.module, module),
    as: as === undefined ? scope.as : [...scope.as, as],
    shallowAs: shallowPrefix === undefined ? scope.shallowAs : [...scope.shallowAs, shallowPrefix],
    controller: controller ?? scope.controller,
    shallow,
  };
}

// --- resources ---------------------------------------------------------------
//
// A resource R keeps the scope of its block (`R.body`); its member, collection,
// new and nested scopes are derived from that:
//   member      /users/:id     names [prefix, …as, user]
//   collection  /users         names [prefix, …as, users]
//   new         /users/new     names [prefix, new, …as, user]
//   nested      /users/:user_id, name prefix user (Rails' nested scope)
// A shallow resource nested in another one has its member routes (and the
// scope its own children nest in) on the shallow path and prefix instead:
// the namespaces' paths and names, without the parent resources.

/** True when R's member routes and nesting drop the parent resources. */
function isShallow(R) {
  return !R.singleton && R.shallow && R.isNested;
}

function memberScope(R) {
  const b = R.body;
  if (R.singleton) return { ...b, path: [...b.path, R.pathSeg], level: 'member', nameHead: [], nameTail: R.memberName };
  const shallow = isShallow(R);
  return {
    ...b,
    path: [...(shallow ? b.shallowPath : b.path), R.pathSeg, `:${R.param}`],
    as: shallow ? b.shallowAs : b.as,
    level: 'member',
    nameHead: [],
    nameTail: R.memberName,
  };
}

function collectionScope(R) {
  const b = R.body;
  return { ...b, path: [...b.path, R.pathSeg], level: 'collection', nameHead: [], nameTail: R.collectionName };
}

function newScope(R) {
  const b = R.body;
  return { ...b, path: [...b.path, R.pathSeg, 'new'], level: 'new', nameHead: ['new'], nameTail: R.memberName };
}

function nestedScope(R) {
  const b = R.body;
  const shallow = isShallow(R);
  const path = R.singleton ? [...b.path, R.pathSeg] : [...(shallow ? b.shallowPath : b.path), R.pathSeg, `:${R.memberName}_${R.param}`];
  const as = [...(shallow ? b.shallowAs : b.as), R.memberName];
  return { ...b, path, as, level: 'nested', nested: true, nameHead: undefined, nameTail: undefined };
}

/** The member / collection / new scope of the resource around `scope`; throws Skip('unreadable') outside one. */
function levelScope(scope, level) {
  const R = scope.resource;
  if (!R) throw new Skip('unreadable');
  if (level === 'member') return memberScope(R);
  if (level === 'collection') return R.singleton ? memberScope(R) : collectionScope(R);
  if (level === 'new') return newScope(R);
  throw new Skip('unreadable');
}

/** The scope a verb call declares its route in: on: …, or Rails' default inside a resource block. */
function verbScope(call, method, scope) {
  if (method === 'root') return scope;
  const { options } = callArgs(call);
  const on = optionValue(options, 'on');
  if (on !== undefined) return levelScope(scope, on);
  if (scope.level === 'resources') return nestedScope(scope.resource);
  if (scope.level === 'resource') return memberScope(scope.resource);
  return scope;
}

/** One default-action route of a resource. */
function actionRoute(R, scope, verb, action, ownPath, prefix, line) {
  return {
    framework: FRAMEWORK,
    method: verb,
    path: joinRoutePaths(...scope.path, ownPath),
    handlerSymbolIndex: null,
    handlerText: `${qualify(R.controller, R.body.module)}#${action}`,
    line,
    name: nameFor(scope, prefix),
  };
}

/** The default-action routes of R for `actions`, in Rails' order. */
function defaultRoutes(R, actions, line) {
  const out = [];
  const want = new Set(actions);
  const order = R.singleton ? SINGULAR_ACTIONS : PLURAL_ACTIONS;
  for (const action of order) {
    if (!want.has(action)) continue;
    if (action === 'index') out.push(actionRoute(R, collectionScope(R), 'GET', 'index', '', null, line));
    else if (action === 'create') out.push(actionRoute(R, levelScope({ resource: R }, 'collection'), 'POST', 'create', '', null, line));
    else if (action === 'new') out.push(actionRoute(R, newScope(R), 'GET', 'new', '', null, line));
    else if (action === 'edit') out.push(actionRoute(R, memberScope(R), 'GET', 'edit', 'edit', 'edit', line));
    else if (action === 'show') out.push(actionRoute(R, memberScope(R), 'GET', 'show', '', null, line));
    else if (action === 'update') {
      out.push(actionRoute(R, memberScope(R), 'PATCH', 'update', '', null, line));
      out.push(actionRoute(R, memberScope(R), 'PUT', 'update', '', null, line));
    } else if (action === 'destroy') out.push(actionRoute(R, memberScope(R), 'DELETE', 'destroy', '', null, line));
  }
  return out;
}

/** `resources` / `resource`: the block's routes, its concerns, then the default actions. */
function readResources(call, method, scope, ctx) {
  const { positional, options, splat } = callArgs(call);
  if (splat) throw new Skip('variable');
  if (positional.length === 0) throw new Skip('unreadable');
  const names = positional.map(literal);
  if (names.some((n) => n === null)) throw new Skip('variable');
  const only = listOption(options, 'only');
  const except = listOption(options, 'except');
  const controller = optionValue(options, 'controller');
  const path = optionValue(options, 'path');
  const as = optionValue(options, 'as');
  const param = optionValue(options, 'param') ?? 'id';
  const module = optionValue(options, 'module');
  const shallowOpt = boolOption(options, 'shallow');
  const concerns = listOption(options, 'concerns') ?? [];
  const singleton = method === 'resource';
  // A resource in a resource block nests under it.
  const outer = scope.level === 'resources' || scope.level === 'resource' ? nestedScope(scope.resource) : scope;
  const shallow = shallowOpt ?? outer.shallow;
  const line = lineOf(call);
  for (const name of names) {
    const own = as ?? name;
    let memberName;
    let collectionName;
    if (singleton) {
      memberName = own;
      collectionName = own;
    } else {
      collectionName = own;
      memberName = singularize(own);
      if (memberName === collectionName) collectionName = `${own}_index`;
    }
    const R = {
      singleton,
      memberName,
      collectionName,
      pathSeg: path ?? name,
      param,
      controller: controller ?? (singleton ? pluralize(name) : name),
      shallow,
      isNested: Boolean(outer.nested),
      body: null,
    };
    R.body = {
      ...outer,
      module: module === undefined ? outer.module : nest(outer.module, module),
      controller: R.controller,
      shallow,
      level: singleton ? 'resource' : 'resources',
      resource: R,
      nameHead: undefined,
      nameTail: undefined,
    };
    readBlock(call, R.body, ctx);
    for (const c of concerns) expandConcern(c, call, R.body, ctx);
    let actions = singleton ? SINGULAR_ACTIONS : PLURAL_ACTIONS;
    if (only !== undefined) actions = actions.filter((a) => only.includes(a));
    if (except !== undefined) actions = actions.filter((a) => !except.includes(a));
    ctx.routes.push(...defaultRoutes(R, actions, line));
  }
}

// --- concerns, draw, mount -----------------------------------------------------

/** `concern :name do … end`: kept until a resource or a concerns call uses it. */
function defineConcern(call, ctx) {
  const { positional } = callArgs(call);
  const name = positional[0] ? literal(positional[0]) : null;
  if (name === null) throw new Skip('variable');
  const body = call.childForFieldName('block')?.childForFieldName('body') ?? null;
  if (!body) throw new Skip('unreadable'); // concern :name, SomeCallable
  ctx.concerns.set(name, body);
}

/** Reads concern `name` in `scope` (where it is used); an unknown or recursive one is skipped. */
function expandConcern(name, call, scope, ctx) {
  const body = ctx.concerns.get(name);
  const key = `concern:${name}`;
  if (!body || ctx.active.has(key)) {
    ctx.skipped.push(skipOf(call, 'unreadable'));
    return;
  }
  ctx.active.add(key);
  try {
    readStatements(body, scope, ctx);
  } finally {
    ctx.active.delete(key);
  }
}

/** `concerns :a, :b`. */
function readConcerns(call, scope, ctx) {
  const { positional, splat } = callArgs(call);
  if (splat) throw new Skip('variable');
  const names = positional.flatMap((p) => literalList(p) ?? [null]);
  if (names.some((n) => n === null)) throw new Skip('variable');
  for (const name of names) expandConcern(name, call, scope, ctx);
}

/** The repo path of the file `draw name` reads (config/routes/<name>.rb of the app root). */
function drawPath(appRoot, name) {
  const file = `config/routes/${name.replace(/^\/+/, '')}.rb`;
  return appRoot ? `${appRoot}/${file}` : file;
}

/** `draw :name`: the draw file's routes in `scope`, at the line of the draw call. */
function readDraw(call, scope, ctx) {
  const { positional, splat } = callArgs(call);
  const name = positional[0] ? literal(positional[0]) : undefined;
  if (splat || name === null) {
    ctx.skipped.push(skipOf(call, 'variable'));
    return;
  }
  const file = name ? drawPath(ctx.appRoot, name) : null;
  let root = null;
  if (file && ctx.parseFile && !ctx.active.has(file)) {
    try {
      root = ctx.parseFile(file);
    } catch {
      root = null;
    }
  }
  if (!root || root.hasError) {
    ctx.skipped.push(skipOf(call, 'unreadable'));
    return;
  }
  const sub = { ...ctx, routes: [], skipped: [] };
  ctx.active.add(file);
  try {
    readStatements(root, scope, sub);
  } finally {
    ctx.active.delete(file);
  }
  const line = lineOf(call);
  ctx.routes.push(...sub.routes.map((r) => ({ ...r, line })));
  ctx.skipped.push(...sub.skipped.map((s) => ({ ...s, line })));
}

const CONSTANT_PATH = /^(::)?[A-Z]\w*(::[A-Z]\w*)*$/;

/** Rails' default name for a mounted app: the engine's module (reports_engine) or the class (sidekiq_web). */
function mountName(appText) {
  if (!CONSTANT_PATH.test(appText)) return null;
  const parts = appText.replace(/^::/, '').split('::');
  if (parts.length > 1 && parts[parts.length - 1] === 'Engine') parts.pop();
  return parts.map(underscore).join('_');
}

/** `mount App => "/x"` / `mount App, at: "/x"`: an ALL route to the mounted app's label. */
function mountRoute(call, scope) {
  const { positional, options, pathPairs, splat } = callArgs(call);
  if (splat) throw new Skip('variable');
  let app;
  let atNode;
  if (pathPairs.length > 0) {
    if (pathPairs.length > 1 || positional.length > 0) throw new Skip('unreadable');
    app = pathPairs[0].key;
    atNode = pathPairs[0].value;
  } else {
    app = positional[0];
    atNode = options.get('at');
  }
  if (!app || !atNode) throw new Skip('unreadable');
  if (app.type === 'identifier') throw new Skip('variable');
  const at = literal(atNode);
  if (at === null) throw new Skip('variable');
  const as = optionValue(options, 'as');
  const own = as ?? mountName(app.text);
  return {
    framework: FRAMEWORK,
    method: 'ALL',
    path: joinRoutePaths(...scope.path, at),
    handlerSymbolIndex: null,
    handlerText: handlerSourceText(app.text),
    line: lineOf(call),
    name: own === null ? null : routeName(scope.as, own),
  };
}

// --- statements ------------------------------------------------------------------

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
function readBlock(call, scope, ctx) {
  const block = call.childForFieldName('block');
  const body = block?.childForFieldName('body');
  if (body) readStatements(body, scope, ctx);
}

function readStatements(container, scope, ctx) {
  for (const node of namedChildren(container)) readStatement(node, scope, ctx);
}

function readStatement(node, scope, ctx) {
  if (LOOP_NODES.has(node.type)) return skipUnder(node, 'loop', ctx);
  if (CONDITIONAL_NODES.has(node.type)) return skipUnder(node, 'conditional', ctx);
  if (TRANSPARENT_NODES.has(node.type)) return readStatements(node, scope, ctx);
  if (node.type !== 'call') return undefined; // assignments, comments, …
  const method = node.childForFieldName('method')?.text;
  const hasBlock = Boolean(node.childForFieldName('block'));
  if (hasBlock && LOOP_METHODS.has(method)) return skipUnder(node, 'loop', ctx);
  if (node.childForFieldName('receiver')) return undefined;
  try {
    if (VERBS.has(method) || method === 'match' || method === 'root') {
      ctx.routes.push(...routesOfCall(node, method, verbScope(node, method, scope)));
    } else if (method === 'resources' || method === 'resource') {
      readResources(node, method, scope, ctx);
    } else if (method === 'mount') {
      ctx.routes.push(mountRoute(node, scope));
    } else if (RESOURCE_LEVELS.has(method)) {
      if (hasBlock) readBlock(node, levelScope(scope, method), ctx);
    } else if (method === 'nested') {
      if (!scope.resource) throw new Skip('unreadable');
      if (hasBlock) readBlock(node, nestedScope(scope.resource), ctx);
    } else if (method === 'shallow') {
      if (hasBlock) readBlock(node, { ...scope, shallow: true }, ctx);
    } else if (method === 'concern') {
      defineConcern(node, ctx);
    } else if (method === 'concerns') {
      readConcerns(node, scope, ctx);
    } else if (method === 'draw') {
      readDraw(node, scope, ctx);
    } else if (method === 'namespace' || method === 'scope' || method === 'controller') {
      if (hasBlock) readBlock(node, innerScope(node, method, scope), ctx);
    } else if (IGNORED.has(method)) {
      // URL helpers, not routes.
    } else if (hasBlock) {
      // constraints / defaults, and wrappers such as devise_scope / authenticate: same scope.
      if (TRANSPARENT.has(method) || !ROUTE_CALLS.has(method)) readBlock(node, scope, ctx);
    }
  } catch (err) {
    if (!(err instanceof Skip)) throw err;
    // The call itself for a route call; for a namespace / scope / resources, the routes under it.
    skipUnder(node, err.reason, ctx);
  }
  return undefined;
}

/** True for `X.routes.draw do … end` (Rails.application.routes, Shop::Application.routes). */
function isDrawBlock(node) {
  if (node.type !== 'call' || node.childForFieldName('method')?.text !== 'draw' || !node.childForFieldName('block')) return false;
  const receiver = node.childForFieldName('receiver');
  return receiver?.type === 'call' && receiver.childForFieldName('method')?.text === 'routes';
}

/** The scope at the top of a draw block. */
function topScope() {
  return {
    path: [],
    shallowPath: [],
    module: null,
    as: [],
    shallowAs: [],
    controller: null,
    shallow: false,
    level: null,
    resource: null,
    nested: false,
    nameHead: undefined,
    nameTail: undefined,
  };
}

/**
 * Routes and skipped dynamic routes of a routes.rb tree, in source order
 * (skips sorted by line). `parseFile(path)` returns the parsed tree root of a
 * repo file, or null when it is missing; draw(:name) reads
 * `<appRoot>/config/routes/<name>.rb` through it (without it, a draw is
 * skipped as unreadable). The caller owns (and deletes) the trees it returns.
 *
 * @param {import('web-tree-sitter').Node} root
 * @param {{appRoot?: string, parseFile?: ((path: string) => import('web-tree-sitter').Node|null)|null}} [opts]
 * @returns {{routes: Array<{framework: string, method: string, path: string, handlerSymbolIndex: null, handlerText: string, line: number, name: string|null}>,
 *            skipped: Array<{framework: string, reason: string, line: number, text: string}>}}
 */
export function parseRailsRoutes(root, { appRoot = '', parseFile = null } = {}) {
  const ctx = { routes: [], skipped: [], concerns: new Map(), active: new Set(), appRoot, parseFile };
  walk(root, (n) => {
    if (!isDrawBlock(n)) return true;
    readBlock(n, topScope(), ctx);
    return false;
  });
  ctx.skipped.sort((a, b) => a.line - b.line);
  return { routes: ctx.routes, skipped: ctx.skipped };
}

/**
 * The route rule: config/routes.rb of a detected Rails app only, with the
 * app's draw files read through `parseFile`.
 *
 * @param {{root: object, paths?: string[], railsAppRoots?: string[], parseFile?: (path: string) => object|null}} args
 */
export function detectRailsRoutes({ root, paths = [], railsAppRoots, parseFile = null }) {
  const file = paths.find((p) => isRailsRoutesFile(p, railsAppRoots));
  if (file === undefined) return { routes: [], skipped: [] };
  const appRoot = railsAppRoots.find((r) => railsRoutesPath(r) === file);
  return parseRailsRoutes(root, { appRoot, parseFile });
}
