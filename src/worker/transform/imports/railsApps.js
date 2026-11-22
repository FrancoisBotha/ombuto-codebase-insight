// Rails app detection (RAILS-001, epic 31 §3). The Rails rules (Zeitwerk
// constant resolution, routes, callbacks) apply only inside detected app
// roots, so a monorepo with several apps (or a gem next to an app) works.
//
// A folder is a Rails app root when either:
//   gemfile_lock    its Gemfile.lock lists the railties gem (a spec or a
//                   dependency; a lockfile that does not parse, e.g. with merge
//                   conflict markers, is searched for a `railties (x)` line)
//   application_rb  its config/application.rb defines a subclass of
//                   Rails::Application (`class Application < Rails::Application`,
//                   `class Shop::Application < ::Rails::Application`), outside
//                   comments
// Paths under node_modules/ or a vendored bundle (vendor/bundle/) are not
// looked at.
//
// Per app, lib autoloading comes from literal settings in the app's
// config/application.rb only (nothing is evaluated; read for a lockfile-only
// app too when the file exists):
//   config.autoload_lib(...) / config.autoload_lib_once(...)      → 'lib'
//   config.autoload_paths / eager_load_paths / autoload_once_paths
//     `<<`, `+=`, `=` or `.push` / `.unshift` / `.concat` with
//     Rails.root.join("a", "b") / root.join / config.root.join   → 'a/b'
//     "#{root}/a" / "#{config.root}/a" / "#{Rails.root}/a"        → 'a'
//     %W(#{config.root}/a #{root}/b)                              → 'a', 'b'
// autoloadPaths are relative to the app root, in source order, each once;
// autoloadLib is true when 'lib' itself is one of them. Anything computed
// (variables, Dir globs, ENV) is not read.
import { readGemfileLock } from '../../deps/lockfiles/gemfileLock.js';
import { dirOf } from './pathUtils.js';

const LOCKFILE = 'Gemfile.lock';
const APPLICATION_RB = 'config/application.rb';
const RAILS_APPLICATION = /^[ \t]*class[ \t]+(?:::)?[A-Z]\w*(?:::[A-Z]\w*)*[ \t]*<[ \t]*(?:::)?Rails::Application\b/m;
const RAILTIES_LINE = /^ {4}railties \(/m;
const SKIPPED = /(?:^|\/)node_modules\/|(?:^|\/)vendor\/bundle\//;

const AUTOLOAD_LIB = /\bconfig\.autoload_lib(?:_once)?\b/;
const AUTOLOAD_PATHS = /\bconfig\.(?:autoload_paths|eager_load_paths|autoload_once_paths)\b(.*)$/gm;
const ROOT_JOIN = /\b(?:Rails\.root|config\.root|root)\.join\(([^)]*)\)/g;
const ROOT_INTERPOLATION = /#\{\s*(?:Rails\.root|config\.root|root)\s*\}\/([\w./-]+)/g;

/**
 * @typedef {{root: string, via: Array<'gemfile_lock'|'application_rb'>,
 *            autoloadLib: boolean, autoloadPaths: string[]}} RailsApp
 */

/** Whether a Gemfile.lock text lists railties. */
function listsRailties(text) {
  if (typeof text !== 'string' || text === '') return false;
  try {
    const lock = readGemfileLock(text);
    if (lock.dependencies.some((d) => d.name === 'railties')) return true;
    return lock.sources.some((s) => s.specs.some((spec) => spec.name === 'railties'));
  } catch {
    return RAILTIES_LINE.test(text);
  }
}

/** Ruby source without full-line `#` comments and `=begin … =end` blocks. */
function withoutComments(text) {
  return String(text ?? '')
    .replace(/^=begin\b[\s\S]*?^=end\b.*$/gm, '')
    .replace(/^[ \t]*#.*$/gm, '');
}

/** A literal app-relative path ('lib', 'app/lib'), normalised, or null. */
function cleanPath(p) {
  const parts = String(p).replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (parts.length === 0 || parts.includes('..')) return null;
  return parts.join('/');
}

/**
 * Literal autoload settings of a config/application.rb.
 *
 * @param {string|null} text
 * @returns {{autoloadLib: boolean, autoloadPaths: string[]}}
 */
export function railsAutoloadSettings(text) {
  const src = withoutComments(text);
  const paths = [];
  const add = (p) => {
    const clean = cleanPath(p);
    if (clean !== null && !paths.includes(clean)) paths.push(clean);
  };
  // Settings in source order: walk the lines once.
  for (const line of src.split(/\r?\n/)) {
    if (AUTOLOAD_LIB.test(line)) add('lib');
    for (const m of line.matchAll(AUTOLOAD_PATHS)) {
      const rest = m[1];
      for (const j of rest.matchAll(ROOT_JOIN)) {
        const args = [...j[1].matchAll(/["']([^"'#]+)["']/g)].map((a) => a[1]);
        if (args.length > 0) add(args.join('/'));
      }
      for (const i of rest.matchAll(ROOT_INTERPOLATION)) add(i[1]);
    }
  }
  return { autoloadLib: paths.includes('lib'), autoloadPaths: paths };
}

/**
 * Every Rails app root in a commit's tree, sorted by root ('' is the repo root).
 *
 * @param {{paths: Iterable<string>, readText: (path: string) => string|null}} repo
 * @returns {RailsApp[]}
 */
export function detectRailsApps({ paths, readText }) {
  const found = new Map(); // root → { via: Set, applicationRb: string|null }
  const note = (root, via, applicationRb = null) => {
    const app = found.get(root) ?? { via: new Set(), applicationRb: null };
    app.via.add(via);
    if (applicationRb !== null) app.applicationRb = applicationRb;
    found.set(root, app);
  };
  for (const p of paths) {
    if (SKIPPED.test(p)) continue;
    if (p === LOCKFILE || p.endsWith(`/${LOCKFILE}`)) {
      if (listsRailties(readText(p))) note(dirOf(p), 'gemfile_lock');
    } else if (p === APPLICATION_RB || p.endsWith(`/${APPLICATION_RB}`)) {
      const text = readText(p);
      if (typeof text === 'string' && RAILS_APPLICATION.test(withoutComments(text))) note(dirOf(dirOf(p)), 'application_rb', text);
    }
  }
  const order = ['gemfile_lock', 'application_rb'];
  return [...found.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([root, app]) => {
      // A lockfile-only app still reads its config/application.rb (if any) for autoload settings.
      const config = app.applicationRb ?? readText(root === '' ? APPLICATION_RB : `${root}/${APPLICATION_RB}`);
      return {
        root,
        via: order.filter((v) => app.via.has(v)),
        ...(typeof config === 'string' ? railsAutoloadSettings(config) : { autoloadLib: false, autoloadPaths: [] }),
      };
    });
}

/**
 * The detected app a repo path belongs to: the deepest root that holds it, or null.
 *
 * @param {string} path
 * @param {RailsApp[]} apps
 * @returns {RailsApp|null}
 */
export function railsAppOf(path, apps) {
  let best = null;
  for (const app of apps) {
    const inside = app.root === '' || path.startsWith(`${app.root}/`);
    if (inside && (best === null || app.root.length > best.root.length)) best = app;
  }
  return best;
}
