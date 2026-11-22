// Import resolver for Ruby (RUBY-003, FR-180). The specifiers come from
// src/worker/parse/imports/ruby.js as written; raw_import.kind is the method.
//
//   require_relative 'x'   against the importing file's folder; 'x.rb' unless
//                          the name already ends in .rb. Always in repo, so a
//                          miss counts as unresolved.
//   require 'x'            against the load path, first hit wins: lib/, the
//                          repo root, then every gemspec's require_paths
//                          (relative to the gemspec's folder; a gemspec that
//                          sets none gets RubyGems' default, lib). 'x.rb'
//                          unless the name already ends in .rb.
//   load 'x'               the same roots, with the name exactly as written
//                          (load adds no extension).
//   './x', '../x'          (require / load) relative to the repo root, the
//                          usual working directory; in repo.
//
// Anything else is an external gem or the standard library ('json',
// 'rspec/core'): the specifier stays in raw_import, with no edge and not
// counted. The exception is a name whose first segment is a Ruby file or a
// folder of Ruby files under lib/ or a gemspec require path
// ('acme/missing' next to lib/acme/): that is the repo's own namespace, so a
// miss counts as unresolved. The repo root is left out of that test, so a
// top-level folder (test/, spec/) never turns a gem ('test/unit') in-repo.
//
// kind 'constant' rows (constant references, RAILS-001) go to the Zeitwerk
// resolver of ./rubyConstants.js (RAILS-002, epic 31 FR-184): inside the
// Rails apps ./railsApps.js detects they resolve to the file defining the
// constant; unresolved ones (gems, stdlib) are external, not unresolved
// imports, and are counted per app (summarize → `rails`). Outside every Rails
// app they are external and not counted, so a non-Rails Ruby repo's import
// graph stays require-only (epic 31 §10).
import { dirOf, joinPath } from './pathUtils.js';
import { createRailsConstantContext, railsConstantStats, resolveConstantRef } from './rubyConstants.js';

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });

/**
 * The require_paths a gemspec declares, in order: `s.require_paths = [...]`
 * or `%w[...]`, or `s.require_path = '...'`, else RubyGems' default ['lib'];
 * plus any `s.require_paths << '...'`.
 *
 * @param {string|null} text
 * @returns {string[]}
 */
export function gemspecRequirePaths(text) {
  const src = typeof text === 'string' ? text.replace(/^\s*#.*$/gm, '') : '';
  let paths = null;
  const assign = /\.require_paths\s*=\s*(\[[^\]]*\]|%[wW]\s*([[({<])([^\])}>]*)[\])}>])/.exec(src);
  if (assign) {
    paths = assign[3] !== undefined ? assign[3].split(/\s+/).filter(Boolean) : [...assign[1].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
  } else {
    const single = /\.require_path\s*=\s*["']([^"']+)["']/.exec(src);
    if (single) paths = [single[1]];
  }
  const out = paths && paths.length > 0 ? paths : ['lib'];
  for (const m of src.matchAll(/\.require_paths\s*<<\s*["']([^"']+)["']/g)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** The file name Ruby looks for: require / require_relative add .rb, load does not. */
function fileNameOf(specifier, kind) {
  if (kind === 'load' || specifier.endsWith('.rb')) return specifier;
  return `${specifier}.rb`;
}

export const rubyResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>, readText: (path: string) => string|null}} repo
   */
  createContext({ paths, readText }) {
    const rbDirs = new Set(); // every folder holding Ruby files, at any depth
    const gemspecs = [];
    for (const p of paths) {
      if (p.endsWith('.rb')) {
        for (let d = dirOf(p); d !== '' && !rbDirs.has(d); d = dirOf(d)) rbDirs.add(d);
      } else if (p.endsWith('.gemspec')) gemspecs.push(p);
    }
    const gemRoots = [];
    for (const g of gemspecs.sort()) {
      for (const rp of gemspecRequirePaths(readText(g))) {
        const root = joinPath(dirOf(g), rp);
        if (root !== null && !gemRoots.includes(root)) gemRoots.push(root);
      }
    }
    const roots = ['lib', ''];
    for (const r of gemRoots) if (!roots.includes(r)) roots.push(r);
    // Roots that can make an unresolved name in-repo: everything but the repo root.
    const namespaceRoots = roots.filter((r) => r !== '');
    const rails = createRailsConstantContext({ paths, readText });
    return { paths, rbDirs, roots, namespaceRoots, rails };
  },

  /** Per-app constant counts ({ rails: [{root, resolved, unresolved}] }), or {} without a Rails app. */
  summarize(ctx) {
    return ctx.rails.apps.length > 0 ? { rails: railsConstantStats(ctx.rails) } : {};
  },

  /**
   * @param {{specifier: string, kind: string}} imp
   * @param {string} fromPath
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, fromPath, ctx) {
    const specifier = String(imp.specifier ?? '').trim();
    const kind = String(imp.kind ?? 'require');
    // Constant references (RAILS-001): Zeitwerk naming inside Rails apps only.
    if (kind === 'constant') return resolveConstantRef(imp, fromPath, ctx.rails);
    if (specifier === '' || specifier.startsWith('/') || specifier.startsWith('~') || /^[A-Za-z]:[\\/]/.test(specifier)) {
      return NOT_IN_REPO;
    }
    const name = fileNameOf(specifier, kind);

    if (kind === 'require_relative') {
      const target = joinPath(dirOf(fromPath), name);
      return { inRepo: true, targets: target !== null && ctx.paths.has(target) ? [target] : [] };
    }

    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const target = joinPath('', name);
      return { inRepo: true, targets: target !== null && ctx.paths.has(target) ? [target] : [] };
    }

    for (const root of ctx.roots) {
      const target = joinPath(root, name);
      if (target !== null && ctx.paths.has(target)) return { inRepo: true, targets: [target] };
    }

    const first = specifier.split('/')[0].replace(/\.rb$/, '');
    for (const root of ctx.namespaceRoots) {
      const head = joinPath(root, first);
      if (head !== null && (ctx.paths.has(`${head}.rb`) || ctx.rbDirs.has(head))) return { inRepo: true, targets: [] };
    }
    return NOT_IN_REPO;
  },
});
