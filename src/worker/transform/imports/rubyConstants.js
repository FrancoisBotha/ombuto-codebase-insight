// Zeitwerk constant resolution for Rails apps (RAILS-002, epic 31 FR-184).
// Ruby constant references (raw_import kind 'constant', RAILS-001: specifier
// as written, importedNames the lexical nesting, innermost first) are mapped to
// files the way Rails' autoloader would, inside the Rails apps
// ./railsApps.js detects. Nothing is evaluated; only defaults and literals.
//
// Autoload roots, per app (relative to the app root):
//   app/*            every immediate subfolder of app/ (models, controllers,
//                    services, jobs, ...)
//   app/*/concerns   app/models/concerns, app/controllers/concerns (Rails'
//                    `app/{*,*/concerns}` glob); a root nested in another root
//                    is a root of its own, never a `Concerns` namespace
//   lib (and other literal autoload paths) when RAILS-001's detection read
//                    them from config/application.rb (config.autoload_lib,
//                    config.autoload_paths << ...)
//
// Naming: every .rb file under a root defines the constant its path camelizes
// to, with ActiveSupport's camelize (Zeitwerk's Rails inflector):
// admin/users_controller.rb → Admin::UsersController; every folder is a
// namespace (Admin). Acronyms come from literal `inflect.acronym "API"` calls
// in config/initializers/inflections.rb: api/v1_controller.rb →
// API::V1Controller (without it, Api::V1Controller).
//
// Lookup of a reference `X::Y` in nesting [N1, N2, ...]:
//   1. the head X resolves lexically: N1::X, then N2::X, ..., then top-level
//      X; the first that is a file constant or a namespace folder wins. `::X`
//      skips the nesting (top level only);
//   2. from there, the longest prefix of the full path that a file defines is
//      the target (User::ROLES → user.rb, Admin::UsersController →
//      admin/users_controller.rb).
// A reference that resolves to nothing, or to a constant two files define
// (the same name under two roots), is unresolved: gems, the standard library,
// constants defined inside another file, non-default Zeitwerk setups. It is
// dropped (never an edge on a guess) and counted for its app. References from
// files outside every Rails app are not resolved and not counted, so a
// non-Rails Ruby repo keeps a require-only import graph (epic 31 §10).
import { detectRailsApps, railsAppOf } from './railsApps.js';

const INFLECTIONS_RB = 'config/initializers/inflections.rb';
const ACRONYM = /\.acronym\s*\(?\s*(["'])([^"'#\\]+)\1/g;
const CONSTANT_SEGMENT = /^[A-Z]\w*$/;

/** Ruby source without full-line `#` comments and `=begin … =end` blocks. */
function withoutComments(text) {
  return String(text ?? '')
    .replace(/^=begin\b[\s\S]*?^=end\b.*$/gm, '')
    .replace(/^[ \t]*#.*$/gm, '');
}

/**
 * Literal acronyms of a config/initializers/inflections.rb, as ActiveSupport
 * keys them: lower case → acronym ('api' → 'API'), in source order.
 *
 * @param {string|null} text
 * @returns {Map<string, string>}
 */
export function railsInflectionAcronyms(text) {
  const out = new Map();
  if (typeof text !== 'string') return out;
  for (const m of withoutComments(text).matchAll(ACRONYM)) {
    const word = m[2].trim();
    if (word !== '' && !out.has(word.toLowerCase())) out.set(word.toLowerCase(), word);
  }
  return out;
}

const capitalize = (w) => (w === '' ? '' : w[0].toUpperCase() + w.slice(1).toLowerCase());

/**
 * ActiveSupport's camelize of one file or folder name (no `/`):
 * users_controller → UsersController, with acronyms (api → API).
 *
 * @param {string} segment
 * @param {Map<string, string>} [acronyms]
 */
export function camelizeSegment(segment, acronyms = new Map()) {
  const word = (w) => acronyms.get(w) ?? capitalize(w);
  return String(segment)
    .replace(/^[a-z\d]*/, (m) => word(m))
    .replace(/_([a-z\d]*)/gi, (_, w) => word(w));
}

const prefixOf = (root) => (root === '' ? '' : `${root}/`);

/**
 * The autoload roots of a detected Rails app, as repo paths, sorted.
 *
 * @param {import('./railsApps.js').RailsApp} app
 * @param {Iterable<string>} paths every path in the commit's tree
 * @returns {string[]}
 */
export function autoloadRoots(app, paths) {
  const pre = prefixOf(app.root);
  const appDir = `${pre}app/`;
  const roots = new Set();
  for (const p of paths) {
    if (!p.startsWith(appDir)) continue;
    const parts = p.slice(appDir.length).split('/');
    if (parts.length < 2) continue;
    roots.add(`${appDir}${parts[0]}`);
    if (parts.length >= 3 && parts[1] === 'concerns') roots.add(`${appDir}${parts[0]}/concerns`);
  }
  for (const rel of app.autoloadPaths ?? []) roots.add(`${pre}${rel}`);
  if (app.autoloadLib) roots.add(`${pre}lib`);
  return [...roots].sort();
}

/** The constant index of one app: constant → files defining it, and namespace folders. */
function indexApp(app, paths, readText) {
  const pre = prefixOf(app.root);
  const acronyms = railsInflectionAcronyms(readText(`${pre}${INFLECTIONS_RB}`));
  const roots = autoloadRoots(app, paths);
  const constants = new Map(); // 'Admin::UsersController' → Set of files
  const namespaces = new Set(); // 'Admin'
  for (const p of paths) {
    if (!p.endsWith('.rb')) continue;
    // The deepest root holding the file: a nested root (concerns) is its own root.
    let root = null;
    for (const r of roots) if (p.startsWith(`${r}/`) && (root === null || r.length > root.length)) root = r;
    if (root === null) continue;
    const segs = p.slice(root.length + 1, -3).split('/').map((s) => camelizeSegment(s, acronyms));
    if (!segs.every((s) => CONSTANT_SEGMENT.test(s))) continue; // not a constant name Zeitwerk could load
    for (let i = 1; i < segs.length; i++) namespaces.add(segs.slice(0, i).join('::'));
    const name = segs.join('::');
    if (!constants.has(name)) constants.set(name, new Set());
    constants.get(name).add(p);
  }
  return { app, roots, constants, namespaces, resolved: 0, unresolved: 0 };
}

/**
 * Per-commit context: the Rails apps and their constant indexes.
 *
 * @param {{paths: Iterable<string>, readText: (path: string) => string|null}} repo
 */
export function createRailsConstantContext({ paths, readText }) {
  const list = [...paths];
  const apps = detectRailsApps({ paths: list, readText });
  const read = (p) => {
    const t = readText(p);
    return typeof t === 'string' ? t : null;
  };
  return { apps, indexes: new Map(apps.map((a) => [a, indexApp(a, list, read)])) };
}

const NOT_RESOLVED = Object.freeze({ inRepo: false, targets: [], importedNames: null });

/** The file a constant path resolves to in one app's index, or null. */
function lookup(index, specifier, nesting) {
  const absolute = specifier.startsWith('::');
  const segs = (absolute ? specifier.slice(2) : specifier).split('::');
  if (segs.length === 0 || !segs.every((s) => CONSTANT_SEGMENT.test(s))) return null;
  const scopes = absolute ? [''] : [...nesting.filter((n) => typeof n === 'string' && n !== ''), ''];
  for (const scope of scopes) {
    const head = scope === '' ? segs[0] : `${scope}::${segs[0]}`;
    if (!index.constants.has(head) && !index.namespaces.has(head)) continue;
    const full = [...head.split('::'), ...segs.slice(1)];
    const headLength = full.length - segs.length + 1;
    for (let n = full.length; n >= headLength; n--) {
      const files = index.constants.get(full.slice(0, n).join('::'));
      if (files) return files.size === 1 ? [...files][0] : null; // two files define it: ambiguous
    }
    return null; // the head is found, so Ruby would not look further out
  }
  return null;
}

/**
 * Resolves one constant reference from `fromPath`. Resolved: the defining
 * file as the only target (taken whole: importedNames null, so the nesting is
 * never read as imported names). Unresolved, or outside every Rails app:
 * external (no edge, not an unresolved import); app references are counted
 * on the app's index.
 *
 * @param {{specifier: string, importedNames: string[]|null}} ref
 * @param {string} fromPath
 * @param {ReturnType<typeof createRailsConstantContext>} ctx
 * @returns {{inRepo: boolean, targets: string[], importedNames: null}}
 */
export function resolveConstantRef(ref, fromPath, ctx) {
  const app = railsAppOf(fromPath, ctx.apps);
  if (app === null) return NOT_RESOLVED;
  const index = ctx.indexes.get(app);
  const specifier = String(ref.specifier ?? '').replace(/\s+/g, '');
  const nesting = Array.isArray(ref.importedNames) ? ref.importedNames : [];
  const target = specifier === '' ? null : lookup(index, specifier, nesting);
  if (target === null) {
    index.unresolved++;
    return NOT_RESOLVED;
  }
  index.resolved++;
  return { inRepo: true, targets: [target], importedNames: null };
}

/**
 * Per-app counts of resolved and unresolved constant references so far,
 * sorted by app root.
 *
 * @param {ReturnType<typeof createRailsConstantContext>} ctx
 * @returns {Array<{root: string, resolved: number, unresolved: number}>}
 */
export function railsConstantStats(ctx) {
  return ctx.apps.map((a) => {
    const i = ctx.indexes.get(a);
    return { root: a.root, resolved: i.resolved, unresolved: i.unresolved };
  });
}
