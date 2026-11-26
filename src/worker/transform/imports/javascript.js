// Import resolver for JavaScript, JSX, TypeScript and TSX (MODST-001, FR-035).
//
// A specifier resolves to a file in the analysed commit's tree, tried in order:
//   1. relative ('./x', '../x', '.', '..') or root-absolute ('/x'): from the
//      importing file's folder (the repo root for '/x');
//   2. tsconfig / jsconfig `compilerOptions.paths` of the nearest config at or
//      above the importing file (patterns with one '*', longest prefix wins;
//      targets relative to baseUrl, or to the config's folder without one),
//      following relative `extends`;
//   3. that config's `baseUrl`;
//   4. in-repo workspace packages: any package.json outside node_modules with
//      a `name`. 'name' resolves to its `main` (then `module`, the root
//      `exports` targets). When none of those is in the tree (a dist/ build
//      that is not committed, DEADC-007) it resolves to the source entry: the
//      `source` field, an entry path mapped from dist|build|lib|out to src,
//      then src/index; a package without entry fields resolves to its index.
//      'name/sub' resolves to its `exports` subpath target, else inside the
//      package folder, each mapped from a build folder to src when missing.
// Each candidate is probed as: the exact path; a TS-ESM swap ('./a.js' → a.ts /
// a.tsx, .jsx → .tsx, .mjs → .mts, .cjs → .cts); the path plus a code
// extension; then folder index files. Query strings ('./x.svg?raw') are dropped.
//
// "In repo" (counted for the unresolved share) means relative / root-absolute,
// a matched paths alias (other than a bare '*'), or a workspace package name.
// Any other bare specifier that does not resolve is external: not counted.
import { ancestorsOf, dirOf, isInNodeModules, joinPath, parseJsonc } from './pathUtils.js';

const CODE_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.json'];
const INDEX_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];
const TS_FOR_JS = [
  ['.js', ['.ts', '.tsx', '.d.ts']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts', '.d.mts']],
  ['.cjs', ['.cts', '.d.cts']],
];
const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json'];
const MAX_EXTENDS_DEPTH = 8;

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });

/** The repo file `base` refers to, or null. */
function probe(base, paths) {
  if (base === null) return null;
  if (base !== '' && paths.has(base)) return base;
  for (const [js, tsExts] of TS_FOR_JS) {
    if (base.endsWith(js)) {
      const stem = base.slice(0, -js.length);
      for (const ext of tsExts) if (paths.has(stem + ext)) return stem + ext;
    }
  }
  if (base !== '') for (const ext of CODE_EXTENSIONS) if (paths.has(base + ext)) return base + ext;
  const prefix = base === '' ? 'index' : `${base}/index`;
  for (const ext of INDEX_EXTENSIONS) if (paths.has(prefix + ext)) return prefix + ext;
  return null;
}

const resolvedOrUnresolved = (target) => ({ inRepo: true, targets: target ? [target] : [] });

/** Workspace packages: name → { dir, pkg }. The shallowest package.json wins a name clash. */
function loadWorkspacePackages(paths, readText) {
  const manifests = [...paths]
    .filter((p) => (p === 'package.json' || p.endsWith('/package.json')) && !isInNodeModules(p))
    .sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : a > b ? 1 : 0));
  const byName = new Map();
  for (const p of manifests) {
    const pkg = parseJsonc(readText(p));
    if (!pkg || typeof pkg.name !== 'string' || pkg.name === '' || byName.has(pkg.name)) continue;
    byName.set(pkg.name, { dir: dirOf(p), pkg });
  }
  // Longest names first so '@a/b-c' is tried before '@a/b'.
  return [...byName.entries()].sort((a, b) => b[0].length - a[0].length);
}

// --- Workspace packages built to an uncommitted folder (DEADC-007) ---------------------

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const BUILD_DIR = /^(?:dist|build|lib|out)(?:\/|$)/;
const BUILT_EXTENSION = /(?:\.d)?\.[cm]?[jt]sx?$/;

/** Every string leaf of a package.json value (strings, arrays, condition objects), in order. */
export function stringLeaves(v, out = []) {
  if (typeof v === 'string') {
    if (v !== '') out.push(v);
  } else if (Array.isArray(v)) for (const x of v) stringLeaves(x, out);
  else if (v && typeof v === 'object') for (const x of Object.values(v)) stringLeaves(x, out);
  return out;
}

const isSubpathMap = (exp) => Boolean(exp) && typeof exp === 'object' && !Array.isArray(exp) && Object.keys(exp).some((k) => k.startsWith('.'));

/** The `exports` value for the package root ('.'): the whole value unless it is a subpath map. */
export function rootExports(exp) {
  return isSubpathMap(exp) ? exp['.'] : exp;
}

/** The `exports` targets of subpath `key` ('./x'): an exact key, else the longest matching one-'*' pattern. */
function subpathExports(exp, key) {
  if (!isSubpathMap(exp)) return [];
  if (key in exp) return stringLeaves(exp[key]);
  let best = null;
  for (const [pattern, value] of Object.entries(exp)) {
    const star = pattern.indexOf('*');
    if (star === -1) continue;
    const pre = pattern.slice(0, star);
    const post = pattern.slice(star + 1);
    if (key.length < pre.length + post.length || !key.startsWith(pre) || !key.endsWith(post)) continue;
    if (!best || pre.length > best.pre.length) best = { pre, value, capture: key.slice(pre.length, key.length - post.length) };
  }
  return best ? stringLeaves(best.value).map((t) => t.replace('*', best.capture)) : [];
}

/** The source file of a stem: stem + a source extension, then stem/index + one. */
function probeSourceStem(stem, paths) {
  if (stem === null) return null;
  if (stem !== '') for (const ext of SOURCE_EXTENSIONS) if (paths.has(stem + ext)) return stem + ext;
  const prefix = stem === '' ? 'index' : `${stem}/index`;
  for (const ext of SOURCE_EXTENSIONS) if (paths.has(prefix + ext)) return prefix + ext;
  return null;
}

/**
 * The source file a package's built path maps to: a leading dist|build|lib|out
 * folder swapped for src and the built extension for a source one
 * ('dist/index.cjs' → src/index.ts, 'dist/types/a.d.ts' → src/types/a.ts). Null
 * when `target` (relative to the package folder `dir`) is not under such a folder.
 *
 * @param {string} dir
 * @param {string} target
 * @param {Set<string>} paths
 * @returns {string|null}
 */
export function mapBuiltToSource(dir, target, paths) {
  if (typeof target !== 'string' || target.includes('*')) return null;
  const rel = joinPath(target);
  if (rel === null || !BUILD_DIR.test(rel)) return null;
  const rest = rel.replace(BUILD_DIR, '').replace(BUILT_EXTENSION, '');
  return probeSourceStem(joinPath(dir, 'src', rest), paths);
}

/**
 * The source entry of the package in `dir` whose entry `targets` are not in
 * the tree: its package.json `source` field, then the first target mapped
 * from dist|build|lib|out to src, then src/index.*.
 *
 * @param {string} dir
 * @param {object} pkg  the parsed package.json
 * @param {string[]} targets
 * @param {Set<string>} paths
 * @returns {string|null}
 */
export function packageSourceEntry(dir, pkg, targets, paths) {
  if (typeof pkg.source === 'string' && pkg.source !== '') {
    const hit = probe(joinPath(dir, pkg.source), paths);
    if (hit) return hit;
  }
  for (const t of targets) {
    const hit = mapBuiltToSource(dir, t, paths);
    if (hit) return hit;
  }
  return probeSourceStem(joinPath(dir, 'src'), paths);
}

function packageEntry(dir, pkg, paths) {
  const fields = [pkg.main, pkg.module, ...stringLeaves(rootExports(pkg.exports))];
  for (const f of fields) {
    if (typeof f !== 'string' || f === '') continue;
    const hit = probe(joinPath(dir, f), paths);
    if (hit) return hit;
  }
  const targets = [...fields, pkg.types, pkg.typings].filter((f) => typeof f === 'string' && f !== '');
  // No entry fields: Node's folder index first. Entry fields not in the tree: the source entry.
  if (targets.length === 0) return probe(dir, paths) ?? packageSourceEntry(dir, pkg, [], paths);
  return packageSourceEntry(dir, pkg, targets, paths) ?? probe(dir, paths);
}

/** 'name/sub': the `exports` subpath's target (as is, then mapped to src), the folder path, then it mapped to src. */
function packageSubpath(dir, pkg, sub, paths) {
  const targets = subpathExports(pkg.exports, `./${sub}`);
  for (const t of targets) {
    const hit = probe(joinPath(dir, t), paths);
    if (hit) return hit;
  }
  for (const t of targets) {
    const hit = mapBuiltToSource(dir, t, paths);
    if (hit) return hit;
  }
  return probe(joinPath(dir, sub), paths) ?? mapBuiltToSource(dir, sub, paths);
}

/**
 * Effective { baseUrlDir, pathsBaseDir, paths } of the config at `configPath`,
 * following relative `extends`. Memoised in `cache`.
 */
function loadConfig(configPath, ctx, depth = 0) {
  if (ctx.configs.has(configPath)) return ctx.configs.get(configPath);
  ctx.configs.set(configPath, null); // guards extends cycles
  const json = parseJsonc(ctx.readText(configPath));
  if (!json || typeof json !== 'object') return null;
  const configDir = dirOf(configPath);
  let parent = null;
  const ext = Array.isArray(json.extends) ? json.extends : [json.extends];
  for (const e of ext) {
    if (typeof e !== 'string' || !e.startsWith('.') || depth >= MAX_EXTENDS_DEPTH) continue;
    let target = joinPath(configDir, e);
    if (target !== null && !ctx.paths.has(target) && ctx.paths.has(`${target}.json`)) target = `${target}.json`;
    const loaded = target !== null && ctx.paths.has(target) ? loadConfig(target, ctx, depth + 1) : null;
    if (loaded) parent = { ...parent, ...Object.fromEntries(Object.entries(loaded).filter(([, v]) => v !== null)) };
  }
  const co = json.compilerOptions && typeof json.compilerOptions === 'object' ? json.compilerOptions : {};
  const baseUrlDir = typeof co.baseUrl === 'string' ? joinPath(configDir, co.baseUrl) : parent?.baseUrlDir ?? null;
  let aliases = parent?.paths ?? null;
  let pathsBaseDir = parent?.pathsBaseDir ?? null;
  if (co.paths && typeof co.paths === 'object') {
    aliases = co.paths;
    pathsBaseDir = configDir;
  }
  // TypeScript resolves paths against baseUrl when one is in effect.
  if (aliases && baseUrlDir !== null) pathsBaseDir = baseUrlDir;
  const config = { baseUrlDir, pathsBaseDir, paths: aliases };
  ctx.configs.set(configPath, config);
  return config;
}

/** The effective config for files in `dir` (nearest tsconfig/jsconfig at or above it), or null. */
function configFor(dir, ctx) {
  if (ctx.configByDir.has(dir)) return ctx.configByDir.get(dir);
  let found = null;
  for (const d of ancestorsOf(dir)) {
    for (const name of CONFIG_NAMES) {
      const p = d === '' ? name : `${d}/${name}`;
      if (ctx.paths.has(p)) {
        found = loadConfig(p, ctx);
        if (found) break;
      }
    }
    if (found) break;
  }
  ctx.configByDir.set(dir, found);
  return found;
}

/** Matches `specifier` against tsconfig paths: { matched, target }. */
function resolveAlias(specifier, config, ctx) {
  if (!config?.paths || config.pathsBaseDir === null) return { matched: false, target: null };
  let best = null;
  for (const [pattern, targets] of Object.entries(config.paths)) {
    if (!Array.isArray(targets)) continue;
    const star = pattern.indexOf('*');
    let capture = null;
    if (star === -1) {
      if (pattern === specifier) capture = '';
    } else {
      const pre = pattern.slice(0, star);
      const post = pattern.slice(star + 1);
      if (specifier.length >= pre.length + post.length && specifier.startsWith(pre) && specifier.endsWith(post)) {
        capture = specifier.slice(pre.length, specifier.length - post.length);
      }
    }
    if (capture === null) continue;
    const weight = star === -1 ? Infinity : star;
    if (!best || weight > best.weight) best = { pattern, targets, capture, weight };
  }
  if (!best) return { matched: false, target: null };
  for (const t of best.targets) {
    if (typeof t !== 'string') continue;
    const hit = probe(joinPath(config.pathsBaseDir, t.replace('*', best.capture)), ctx.paths);
    if (hit) return { matched: true, target: hit };
  }
  // A catch-all '*' alias is a fallback list, not a sign the import is local.
  return { matched: best.pattern !== '*', target: null };
}

export const javascriptResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>, readText: (path: string) => string|null}} repo
   */
  createContext({ paths, readText }) {
    return { paths, readText, configs: new Map(), configByDir: new Map(), packages: null };
  },

  /**
   * @param {{specifier: string}} imp
   * @param {string} fromPath
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, fromPath, ctx) {
    const specifier = String(imp.specifier ?? '').replace(/[?#].*$/, '');
    if (specifier === '') return NOT_IN_REPO;
    const fromDir = dirOf(fromPath);

    if (specifier === '.' || specifier === '..' || specifier.startsWith('./') || specifier.startsWith('../')) {
      return resolvedOrUnresolved(probe(joinPath(fromDir, specifier), ctx.paths));
    }
    if (specifier.startsWith('/')) return resolvedOrUnresolved(probe(joinPath(specifier), ctx.paths));

    const config = configFor(fromDir, ctx);
    const alias = resolveAlias(specifier, config, ctx);
    if (alias.target) return resolvedOrUnresolved(alias.target);
    if (config?.baseUrlDir != null) {
      const hit = probe(joinPath(config.baseUrlDir, specifier), ctx.paths);
      if (hit) return resolvedOrUnresolved(hit);
    }

    if (ctx.packages === null) ctx.packages = loadWorkspacePackages(ctx.paths, ctx.readText);
    for (const [name, { dir, pkg }] of ctx.packages) {
      if (specifier === name) return resolvedOrUnresolved(packageEntry(dir, pkg, ctx.paths));
      if (specifier.startsWith(`${name}/`)) {
        return resolvedOrUnresolved(packageSubpath(dir, pkg, specifier.slice(name.length + 1), ctx.paths));
      }
    }
    return alias.matched ? resolvedOrUnresolved(null) : NOT_IN_REPO;
  },
});
