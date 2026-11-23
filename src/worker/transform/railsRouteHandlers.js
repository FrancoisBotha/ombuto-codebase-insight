// Rails route handler resolution (RAILS-005, epic 31 §3 "Route handler
// resolution", FR-185). Pure: works on raw_symbol rows (with their path),
// raw_type_ref rows (extends, mixin) and the detected Rails app roots
// (./imports/railsApps.js). entryPoints.js uses it to put a rails raw_route
// (handler_text `admin/users#index`, handler_symbol_id NULL: the handler is
// in another file) on its controller action in metric_entry_point.
//
// Resolution, inside the Rails app holding the routes file only:
//   1. handler_text must be `controller#action` (`admin/users#index`); a
//      mount label (`ReportsEngine::Engine`) or a Rack endpoint is not an
//      action (not_an_action).
//   2. The controller path camelizes the way Rails and Zeitwerk do
//      (ActiveSupport camelize, literal `inflect.acronym` calls from the
//      app's config/initializers/inflections.rb): admin/users →
//      Admin::UsersController, api/v1/users → API::V1::UsersController with
//      the API acronym. The class must be declared in the app; its Zeitwerk
//      file is app/controllers/admin/users_controller.rb (unknown_controller
//      otherwise).
//   3. The action is the class's public instance method of that name
//      (qualified name `Admin::UsersController#index`), preferring the one in
//      the Zeitwerk file. When the class does not define it, Ruby's method
//      lookup is followed through the repo: the class's mixins (the last
//      included first), then its superclass, recursively. Superclass and
//      mixin names resolve lexically among the app's classes and modules
//      (inside Admin::UsersController, `BaseController` tries
//      Admin::BaseController, then BaseController; `::X` is X only).
//      Framework classes (ActionController::Base) are not in the repo and
//      end the walk. Private and protected methods are never actions
//      (unknown_action when nothing public is found).
// Anything unresolved keeps its route, with no handler symbol; nothing is
// guessed.
import { railsAppOf } from './imports/railsApps.js';
import { camelizeSegment, railsInflectionAcronyms } from './imports/rubyConstants.js';

const HANDLER = /^([a-z0-9_]+(?:\/[a-z0-9_]+)*)#([A-Za-z_]\w*[?!]?)$/;
const NOT_PUBLIC = new Set(['private', 'protected']);
const INFLECTIONS_RB = 'config/initializers/inflections.rb';

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const prefixOf = (root) => (root === '' ? '' : `${root}/`);
const qnOf = (s) => s.qualifiedName ?? s.name;

/**
 * The controller path and action of a rails handler_text, or null when it is
 * not `controller#action`.
 *
 * @param {string|null} text
 * @returns {{controller: string, action: string}|null}
 */
export function parseRailsHandler(text) {
  const m = HANDLER.exec(String(text ?? '').trim());
  return m ? { controller: m[1], action: m[2] } : null;
}

/**
 * The controller constant a route's controller path names: admin/users →
 * Admin::UsersController.
 *
 * @param {string} controller
 * @param {Map<string, string>} [acronyms]  lower case → acronym ('api' → 'API')
 */
export function railsControllerConstant(controller, acronyms = new Map()) {
  return `${String(controller)
    .split('/')
    .map((s) => camelizeSegment(s, acronyms))
    .join('::')}Controller`;
}

/**
 * A resolver for one commit's rails route handlers.
 *
 * @param {{apps: Array<{root: string}>,
 *          symbols: Array<{id: number, path: string, kind: string, name: string, qualifiedName?: string|null,
 *                          visibility?: string|null, startLine?: number}>,
 *          typeRefs?: Array<{symbolId: number, kind: string, targetName: string}>,
 *          readText?: (path: string) => string|null}} args
 */
export function createRailsRouteResolver({ apps = [], symbols = [], typeRefs = [], readText = () => null }) {
  const appKey = (app, qn) => `${app.root}\u0000${qn}`;
  const types = new Map(); // app + qualified name → class / module definitions
  const methods = new Map(); // app + method qualified name → public instance methods
  const appOfSymbol = new Map();
  for (const s of symbols) {
    const app = railsAppOf(s.path, apps);
    if (app === null) continue;
    appOfSymbol.set(s.id, app);
    const qn = qnOf(s);
    if ((s.kind === 'class' || s.kind === 'module') && !String(s.name).startsWith('class <<')) {
      const key = appKey(app, qn);
      if (!types.has(key)) types.set(key, []);
      types.get(key).push(s);
    } else if (s.kind === 'method' && String(qn).includes('#') && !NOT_PUBLIC.has(s.visibility)) {
      const key = appKey(app, qn);
      if (!methods.has(key)) methods.set(key, []);
      methods.get(key).push(s);
    }
  }
  for (const list of [...types.values(), ...methods.values()]) list.sort((a, b) => cmp(a.path, b.path) || (a.startLine ?? 0) - (b.startLine ?? 0) || a.id - b.id);

  const refsBySymbol = new Map();
  for (const r of typeRefs) {
    if (!appOfSymbol.has(r.symbolId) || (r.kind !== 'extends' && r.kind !== 'mixin')) continue;
    if (!refsBySymbol.has(r.symbolId)) refsBySymbol.set(r.symbolId, []);
    refsBySymbol.get(r.symbolId).push(r);
  }

  const acronymsCache = new Map();
  const acronymsOf = (app) => {
    if (!acronymsCache.has(app.root)) {
      const text = readText(`${prefixOf(app.root)}${INFLECTIONS_RB}`);
      acronymsCache.set(app.root, railsInflectionAcronyms(typeof text === 'string' ? text : null));
    }
    return acronymsCache.get(app.root);
  };

  /** The app class or module a superclass / mixin written inside `fromQn` names (lexical lookup), or null. */
  function resolveType(app, written, fromQn) {
    const name = String(written).replace(/^::/, '');
    const candidates = [];
    if (!String(written).startsWith('::')) {
      const scope = String(fromQn).split('::').slice(0, -1);
      for (let i = scope.length; i > 0; i--) candidates.push(`${scope.slice(0, i).join('::')}::${name}`);
    }
    candidates.push(name);
    return candidates.find((c) => c !== fromQn && types.has(appKey(app, c))) ?? null;
  }

  /** Ancestors of `qn` after itself, in Ruby's lookup order: mixins (last first), then the superclass's chain. */
  function ancestorsOf(app, qn, seen) {
    const defs = types.get(appKey(app, qn)) ?? [];
    const refs = defs.flatMap((d) => refsBySymbol.get(d.id) ?? []);
    const mixins = refs.filter((r) => r.kind === 'mixin').map((r) => resolveType(app, r.targetName, qn)).filter((m) => m !== null);
    const supers = [...new Set(refs.filter((r) => r.kind === 'extends').map((r) => resolveType(app, r.targetName, qn)).filter((s) => s !== null))];
    const out = [];
    for (const m of mixins.reverse()) {
      if (seen.has(m)) continue;
      seen.add(m);
      out.push(m, ...ancestorsOf(app, m, seen));
    }
    // Two different superclasses for one class (conflicting reopenings) are not guessed between.
    if (supers.length === 1 && !seen.has(supers[0])) {
      seen.add(supers[0]);
      out.push(supers[0], ...ancestorsOf(app, supers[0], seen));
    }
    return out;
  }

  /** The public method `owner#action`, preferring `preferredPath`; null when absent. */
  function methodOf(app, owner, action, preferredPath = null) {
    const list = methods.get(appKey(app, `${owner}#${action}`)) ?? [];
    if (list.length === 0) return null;
    return list.find((m) => m.path === preferredPath) ?? list[0];
  }

  /**
   * Resolves one route's handler.
   *
   * @param {{handlerText: string|null, routePath: string}} route  routePath: the routes file
   * @returns {{status: 'resolved'|'not_an_action'|'outside_rails_app'|'unknown_controller'|'unknown_action',
   *            controller: string|null, action: string|null, symbol: object|null}}
   */
  function resolve({ handlerText, routePath }) {
    const parsed = parseRailsHandler(handlerText);
    if (parsed === null) return { status: 'not_an_action', controller: null, action: null, symbol: null };
    const app = railsAppOf(String(routePath ?? ''), apps);
    if (app === null) return { status: 'outside_rails_app', controller: null, action: parsed.action, symbol: null };
    const controller = railsControllerConstant(parsed.controller, acronymsOf(app));
    const out = { controller, action: parsed.action };
    if (!types.has(appKey(app, controller))) return { status: 'unknown_controller', ...out, symbol: null };
    const zeitwerkPath = `${prefixOf(app.root)}app/controllers/${parsed.controller}_controller.rb`;
    const own = methodOf(app, controller, parsed.action, zeitwerkPath);
    if (own) return { status: 'resolved', ...out, symbol: own };
    for (const ancestor of ancestorsOf(app, controller, new Set([controller]))) {
      const inherited = methodOf(app, ancestor, parsed.action);
      if (inherited) return { status: 'resolved', ...out, symbol: inherited };
    }
    return { status: 'unknown_action', ...out, symbol: null };
  }

  return { resolve };
}
