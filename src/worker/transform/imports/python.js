// Import resolver for Python (MODST-001, FR-035).
//
// A dotted module 'a.b' under a root R is the first of R/a/b.py, R/a/b.pyi,
// R/a/b/__init__.py, R/a/b/__init__.pyi present in the commit's tree.
//
//   relative   'from .x import y' / 'from .. import y': from the importing
//              file's package, one folder up per extra dot;
//   absolute   'import a.b' / 'from a.b import c', tried against these roots
//              in order: the importing file's own folder when it is not a
//              package (scripts), the repo root, 'src' (src layout), then the
//              parent folder of every top-level package (a folder with
//              __init__.py whose parent has none).
// For 'from M import n1, n2' each name that is a submodule (M/n1.py) resolves
// to that file, any other name to M itself; one import can so yield several
// targets. 'import a.b' and 'from M import *' resolve to the module only.
//
// "In repo" (counted for the unresolved share) means relative, or absolute
// with a first segment that exists as a module or folder of Python files
// under one of the roots. Anything else that does not resolve is external.
import { dirOf, joinPath } from './pathUtils.js';

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });

/**
 * The file for module path `base` ('app/models'), or null. `packageOnly`
 * (a bare relative 'from . import x') looks at the folder's __init__ only.
 */
function moduleFile(base, paths, packageOnly = false) {
  if (base === null) return null;
  const prefix = base === '' ? '' : `${base}/`;
  if (base !== '' && !packageOnly) {
    for (const ext of ['.py', '.pyi']) if (paths.has(base + ext)) return base + ext;
  }
  for (const init of ['__init__.py', '__init__.pyi']) if (paths.has(prefix + init)) return prefix + init;
  return null;
}

/** Targets of importing `names` (or the whole module when null) from module path `base`. */
function fromTargets(base, names, paths, packageOnly = false) {
  if (base === null) return [];
  const mod = moduleFile(base, paths, packageOnly);
  if (!names || names.length === 0) return mod ? [mod] : [];
  const out = [];
  for (const name of names) {
    const sub = moduleFile(joinPath(base, name), paths);
    const hit = sub ?? mod;
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

export const pythonResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>}} repo
   */
  createContext({ paths }) {
    const packageDirs = new Set();
    const pyDirs = new Set(); // every folder holding Python files, at any depth
    for (const p of paths) {
      if (!/\.pyi?$/.test(p)) continue;
      const dir = dirOf(p);
      const base = p.slice(dir === '' ? 0 : dir.length + 1);
      if (base === '__init__.py' || base === '__init__.pyi') packageDirs.add(dir);
      for (let d = dir; d !== '' && !pyDirs.has(d); d = dirOf(d)) pyDirs.add(d);
    }
    const roots = [''];
    if ([...paths].some((p) => p.startsWith('src/'))) roots.push('src');
    const packageRoots = new Set();
    for (const d of packageDirs) {
      if (d === '') continue;
      const parent = dirOf(d);
      if (!packageDirs.has(parent) || parent === '') packageRoots.add(parent);
    }
    for (const r of [...packageRoots].sort()) if (!roots.includes(r)) roots.push(r);
    return { paths, packageDirs, pyDirs, roots };
  },

  /**
   * @param {{specifier: string, importedNames: string[]|null}} imp
   * @param {string} fromPath
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, fromPath, ctx) {
    const specifier = String(imp.specifier ?? '');
    const names = Array.isArray(imp.importedNames) ? imp.importedNames : null;
    const fromDir = dirOf(fromPath);

    if (specifier.startsWith('.')) {
      const dots = specifier.match(/^\.+/)[0].length;
      let base = fromDir;
      for (let i = 1; i < dots && base !== null; i++) base = base === '' ? null : dirOf(base);
      const rest = specifier.slice(dots).replace(/\./g, '/');
      const target = base === null ? null : joinPath(base, rest);
      return { inRepo: true, targets: fromTargets(target, names, ctx.paths, rest === '') };
    }
    if (specifier === '') return NOT_IN_REPO;

    const modulePath = specifier.replace(/\./g, '/');
    const first = modulePath.split('/')[0];
    const roots = ctx.packageDirs.has(fromDir) || ctx.roots.includes(fromDir) ? ctx.roots : [fromDir, ...ctx.roots];
    let inRepo = false;
    for (const root of roots) {
      const targets = fromTargets(joinPath(root, modulePath), names, ctx.paths);
      if (targets.length > 0) return { inRepo: true, targets };
      const head = joinPath(root, first);
      if (!inRepo && (moduleFile(head, ctx.paths) || ctx.pyDirs.has(head))) inRepo = true;
    }
    return inRepo ? { inRepo: true, targets: [] } : NOT_IN_REPO;
  },
});
