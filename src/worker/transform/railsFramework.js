// Rails framework-invoked code (RAILS-007, epic 31 FR-186). Pure: works on
// raw_symbol rows (with their path), raw_type_ref rows and the detected Rails
// app roots (./imports/railsApps.js). Every rule here applies only to files
// inside a detected app root, and superclasses resolve within the same app.
//
// Class roles. A Ruby class's role comes from its superclass chain
// (raw_type_ref kind extends) and mixins (kind mixin), over every definition
// of its qualified name in the app (a reopened class shares them):
//   active_job     superclass ApplicationJob or ActiveJob::Base
//   sidekiq        includes Sidekiq::Job or Sidekiq::Worker
//   action_mailer  superclass ApplicationMailer or ActionMailer::Base
//   action_cable   superclass ApplicationCable::Channel
//   controller     superclass ApplicationController, ActionController::Base
//                  or ActionController::API
// A superclass that is not one of these is looked up among the app's classes
// with Ruby's lexical rule (inside Admin::X, `Base` tries Admin::Base, then
// Base; `::Base` is Base only) and its roles are inherited. Unresolved
// superclasses (gems) give nothing; cycles stop.
//
// Entry points (railsEntryPoints; epic 27 kinds), on instance methods (`#` in
// the qualified name) declared in the class:
//   job      `perform` of an active_job or sidekiq class (active_job wins
//            when both apply), rule active_job / sidekiq
//   event    every public method of an action_mailer class, rule action_mailer
//   message  every public method of an action_cable class, rule action_cable
// The fifth Rails rule, rails_initializer (the top level of
// config/initializers/*.rb), is found by Extract files
// (src/worker/parse/entryPoints/rails.js) and kept by Transform only when
// isRailsInitializerPath holds.
//
// Dead-code allowances (railsFrameworkInvoked): methods the framework or the
// views call, so deadCode.js sets possible_dynamic_use = 1 and never reports
// them as likely dead:
//   - public methods of controller classes;
//   - helper_method targets: names in `helper_method :a, :b` in any file
//     under the app's app/controllers/, matched to methods of that name (any
//     visibility) in files under app/controllers/ (concerns included);
//   - public methods in files under the app's app/helpers/ (called from
//     views, which are not parsed);
//   - `perform` of job and Sidekiq classes (any visibility);
//   - methods of mailer and channel classes (any visibility);
//   - RAILS_FRAMEWORK_HOOKS, in any class of the app.
import { railsAppOf } from './imports/railsApps.js';

/** Rules of the Rails entry points (raw_entry_point.rule / metric_entry_point.rule). */
export const RAILS_ENTRY_RULES = Object.freeze(['active_job', 'sidekiq', 'action_mailer', 'action_cable', 'rails_initializer']);

/** Framework superclasses (as written, without a leading `::`) → class role. */
const FRAMEWORK_SUPERCLASSES = new Map([
  ['ApplicationJob', 'active_job'],
  ['ActiveJob::Base', 'active_job'],
  ['ApplicationMailer', 'action_mailer'],
  ['ActionMailer::Base', 'action_mailer'],
  ['ApplicationCable::Channel', 'action_cable'],
  ['ApplicationController', 'controller'],
  ['ActionController::Base', 'controller'],
  ['ActionController::API', 'controller'],
]);
/** Framework mixins → class role. */
const FRAMEWORK_MIXINS = new Map([
  ['Sidekiq::Job', 'sidekiq'],
  ['Sidekiq::Worker', 'sidekiq'],
]);

/**
 * Methods Rails (Action Pack, Active Model, Active Support, serializers)
 * calls by name on any object: URL building, partial and form lookup, JSON
 * and string conversion. Kept short on purpose; extend only with hooks the
 * framework itself invokes.
 */
export const RAILS_FRAMEWORK_HOOKS = Object.freeze([
  'to_param', // url_for / path helpers
  'to_partial_path', // render @record
  'to_model', // form_with model:, url_for
  'to_key', // dom_id, form ids
  'model_name', // form and route naming
  'as_json', // render json:, to_json
  'serializable_hash', // as_json / to_xml
  'to_s', // string interpolation in views
]);

const HELPER_METHOD_CALL = /^[ \t]*helper_method[ \t(]+(:[A-Za-z_]\w*[?!=]?(?:[ \t]*,[ \t]*:[A-Za-z_]\w*[?!=]?)*)/gm;
const INITIALIZER = /^config\/initializers\/[^/]+\.rb$/;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const relativeTo = (app, path) => (app.root === '' ? path : path.slice(app.root.length + 1));
const isInstanceMethod = (s) => s.kind === 'method' && String(s.qualifiedName ?? '').includes('#');
const stripRoot = (name) => String(name).replace(/^::/, '');

/**
 * Whether `path` is a config/initializers/*.rb file directly under the app
 * root that holds it.
 *
 * @param {string} path
 * @param {Array<{root: string}>} apps
 */
export function isRailsInitializerPath(path, apps) {
  const app = railsAppOf(path, apps ?? []);
  return app !== null && INITIALIZER.test(relativeTo(app, path));
}

/**
 * The Rails view of a commit's symbols: each symbol's app, the class roles
 * and the methods per class. Symbols outside every app are left out.
 *
 * @param {{apps: Array<{root: string}>, symbols: Array<{id: number, path: string, kind: string, name: string,
 *          qualifiedName?: string|null, parentId?: number|null, visibility?: string|null, startLine?: number}>,
 *          typeRefs: Array<{symbolId: number, kind: string, targetName: string}>}} args
 */
function railsModel({ apps = [], symbols = [], typeRefs = [] }) {
  const appOf = new Map(); // symbol id → app
  const inApp = [];
  for (const s of symbols) {
    const app = railsAppOf(s.path, apps);
    if (app === null) continue;
    appOf.set(s.id, app);
    inApp.push(s);
  }
  const refsBySymbol = new Map();
  for (const r of typeRefs) {
    if (!appOf.has(r.symbolId)) continue;
    if (!refsBySymbol.has(r.symbolId)) refsBySymbol.set(r.symbolId, []);
    refsBySymbol.get(r.symbolId).push(r);
  }
  // Class definitions per app and qualified name.
  const classes = new Map(); // `${root}\0${qn}` → class symbols
  for (const s of inApp) {
    if (s.kind !== 'class' || String(s.name).startsWith('class <<')) continue;
    const key = `${appOf.get(s.id).root}\u0000${s.qualifiedName ?? s.name}`;
    if (!classes.has(key)) classes.set(key, []);
    classes.get(key).push(s);
  }

  const memo = new Map();
  /** Roles of the class `qn` in `app`. */
  function rolesOf(app, qn, visiting = new Set()) {
    const key = `${app.root}\u0000${qn}`;
    if (memo.has(key)) return memo.get(key);
    if (visiting.has(key)) return new Set();
    visiting.add(key);
    const roles = new Set();
    for (const def of classes.get(key) ?? []) {
      for (const r of refsBySymbol.get(def.id) ?? []) {
        const target = stripRoot(r.targetName);
        if (r.kind === 'mixin') {
          if (FRAMEWORK_MIXINS.has(target)) roles.add(FRAMEWORK_MIXINS.get(target));
          continue;
        }
        if (r.kind !== 'extends') continue;
        if (FRAMEWORK_SUPERCLASSES.has(target)) {
          roles.add(FRAMEWORK_SUPERCLASSES.get(target));
          continue;
        }
        const parent = resolveClass(app, String(r.targetName), qn);
        if (parent !== null) for (const role of rolesOf(app, parent, visiting)) roles.add(role);
      }
    }
    visiting.delete(key);
    memo.set(key, roles);
    return roles;
  }
  /** The app class a superclass written inside `fromQn` names (lexical lookup), or null. */
  function resolveClass(app, written, fromQn) {
    const name = stripRoot(written);
    const candidates = [];
    if (!written.startsWith('::')) {
      const scope = String(fromQn).split('::').slice(0, -1);
      for (let i = scope.length; i > 0; i--) candidates.push(`${scope.slice(0, i).join('::')}::${name}`);
    }
    candidates.push(name);
    return candidates.find((c) => c !== fromQn && classes.has(`${app.root}\u0000${c}`)) ?? null;
  }

  const byId = new Map(inApp.map((s) => [s.id, s]));
  /** Roles of a method's owning class (empty for a module or a top-level def). */
  const ownerRoles = (m) => {
    const owner = m.parentId != null ? byId.get(m.parentId) : null;
    if (!owner || owner.kind !== 'class') return new Set();
    return rolesOf(appOf.get(owner.id), owner.qualifiedName ?? owner.name);
  };
  return { inApp, appOf, ownerRoles };
}

/**
 * The Rails job, mailer and channel entry points of a commit, sorted by path,
 * line and label.
 *
 * @param {Parameters<typeof railsModel>[0]} args
 * @returns {Array<{kind: 'job'|'event'|'message', rule: string, label: string, path: string, line: number,
 *                  symbolId: number, symbolName: string}>}
 */
export function railsEntryPoints(args) {
  const { inApp, ownerRoles } = railsModel(args);
  const out = [];
  for (const m of inApp) {
    if (!isInstanceMethod(m)) continue;
    const roles = ownerRoles(m);
    if (roles.size === 0) continue;
    let entry = null;
    if (m.name === 'perform' && roles.has('active_job')) entry = { kind: 'job', rule: 'active_job' };
    else if (m.name === 'perform' && roles.has('sidekiq')) entry = { kind: 'job', rule: 'sidekiq' };
    else if (m.visibility === 'public' && roles.has('action_mailer')) entry = { kind: 'event', rule: 'action_mailer' };
    else if (m.visibility === 'public' && roles.has('action_cable')) entry = { kind: 'message', rule: 'action_cable' };
    if (!entry) continue;
    const name = m.qualifiedName ?? m.name;
    out.push({ ...entry, label: name, path: m.path, line: m.startLine ?? 1, symbolId: m.id, symbolName: name });
  }
  return out.sort((a, b) => cmp(a.path, b.path) || a.line - b.line || cmp(a.label, b.label));
}

/**
 * Ids of the symbols the dead-code allowances cover (see the header).
 *
 * @param {Parameters<typeof railsModel>[0] & {readText?: (path: string) => string|null}} args
 * @returns {Set<number>}
 */
export function railsFrameworkInvoked({ readText = () => null, ...args }) {
  const { inApp, appOf, ownerRoles } = railsModel(args);
  const out = new Set();
  const inFolder = (s, folder) => relativeTo(appOf.get(s.id), s.path).startsWith(folder);

  // helper_method names per app, from its controller files.
  const helperNames = new Map(); // root → Set<name>
  const seenPaths = new Set();
  for (const s of inApp) {
    if (seenPaths.has(s.path) || !inFolder(s, 'app/controllers/')) continue;
    seenPaths.add(s.path);
    const text = readText(s.path);
    if (typeof text !== 'string') continue;
    const root = appOf.get(s.id).root;
    for (const m of text.matchAll(HELPER_METHOD_CALL)) {
      if (!helperNames.has(root)) helperNames.set(root, new Set());
      for (const sym of m[1].split(',')) helperNames.get(root).add(sym.trim().slice(1));
    }
  }

  for (const s of inApp) {
    if (s.kind !== 'method') continue;
    const isPublic = s.visibility === 'public';
    if (RAILS_FRAMEWORK_HOOKS.includes(s.name)) out.add(s.id);
    else if (isPublic && inFolder(s, 'app/helpers/')) out.add(s.id);
    else if (inFolder(s, 'app/controllers/') && helperNames.get(appOf.get(s.id).root)?.has(s.name)) out.add(s.id);
    else if (isInstanceMethod(s)) {
      const roles = ownerRoles(s);
      if (roles.has('controller') && isPublic) out.add(s.id);
      else if (s.name === 'perform' && (roles.has('active_job') || roles.has('sidekiq'))) out.add(s.id);
      else if (roles.has('action_mailer') || roles.has('action_cable')) out.add(s.id);
    }
  }
  return out;
}

/**
 * Paths of the commit's Rails framework files: those declaring a class with
 * a controller, job, Sidekiq, mailer or channel role, and app/helpers files.
 * Their classes are loaded by the framework, so an unimported one is only
 * possibly dead.
 *
 * @param {Parameters<typeof railsModel>[0]} args
 * @returns {Set<string>}
 */
export function railsFrameworkFiles(args) {
  const { inApp, appOf, ownerRoles } = railsModel(args);
  const out = new Set();
  for (const s of inApp) {
    if (relativeTo(appOf.get(s.id), s.path).startsWith('app/helpers/')) out.add(s.path);
    // A class's roles are those its members get.
    else if (s.kind === 'class' && ownerRoles({ parentId: s.id }).size > 0) out.add(s.path);
  }
  return out;
}
