// Import resolver for Java (MODST-002, FR-035).
//
// Source roots are detected two ways and used together:
//   - convention: every folder whose path is or ends with src/main/java or
//     src/test/java (Maven / Gradle layout);
//   - package declaration: for a file D/F.java declaring `package a.b;` where
//     D ends with a/b, the folder D minus a/b is a root (lib/com/x/A.java with
//     `package com.x;` implies root 'lib'; a default-package file implies D).
// Against every root R:
//   'a.b.C'           R/a/b/C.java; when absent the last segment is taken as a
//                     nested type and R/a/b.java is tried, and so on up
//                     ('a.b.C.Inner' → R/a/b/C.java). The longest match wins,
//                     in every root that has it.
//   'a.b.*'           every .java file directly in R/a/b.
//   static imports    arrive as their class ('a.b.C', names ["m"]) and resolve
//                     like 'a.b.C'.
//
// "In repo" (counted as unresolved when nothing matches) means the import's
// first two segments ('com.acme') are the first two of a package declared in
// the repo (the first one for one-segment packages). JDK (java.*, javax.*) and
// library packages are never declared in the repo, so they are external.
import { dirOf, joinPath } from './pathUtils.js';

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });
const CONVENTIONAL_ROOTS = ['src/main/java', 'src/test/java'];
const PACKAGE_RE = /^\s*package\s+([\w.\s]+?)\s*;/m;

/** The text with comments blanked (for the package declaration regex). */
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');

const prefixOf = (dottedName) => dottedName.split('.').slice(0, 2).join('.');

export const javaResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>, readText: (p: string) => string|null}} repo
   */
  createContext({ paths, readText }) {
    const roots = new Set();
    const byDir = new Map(); // folder → .java files directly in it
    const packagePrefixes = new Set();
    for (const p of paths) {
      if (!p.endsWith('.java')) continue;
      const dir = dirOf(p);
      if (!byDir.has(dir)) byDir.set(dir, []);
      byDir.get(dir).push(p);
      for (const conv of CONVENTIONAL_ROOTS) {
        const i = `/${dir}/`.indexOf(`/${conv}/`);
        if (i !== -1) roots.add(dir.slice(0, i + conv.length));
      }
      const m = PACKAGE_RE.exec(withoutComments(readText(p) ?? ''));
      const pkg = m ? m[1].replace(/\s+/g, '') : '';
      if (pkg === '') {
        roots.add(dir);
        continue;
      }
      packagePrefixes.add(prefixOf(pkg));
      const pkgPath = pkg.replace(/\./g, '/');
      if (dir === pkgPath) roots.add('');
      else if (dir.endsWith(`/${pkgPath}`)) roots.add(dir.slice(0, dir.length - pkgPath.length - 1));
    }
    for (const files of byDir.values()) files.sort();
    return { paths, roots: [...roots].sort(), byDir, packagePrefixes };
  },

  /**
   * @param {{specifier: string}} imp
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, _fromPath, ctx) {
    const specifier = String(imp.specifier ?? '');
    if (specifier === '') return NOT_IN_REPO;
    const isWildcard = specifier.endsWith('.*');
    const name = isWildcard ? specifier.slice(0, -2) : specifier;
    if (!ctx.packagePrefixes.has(prefixOf(name))) return NOT_IN_REPO;
    const segs = name.split('.');

    if (isWildcard) {
      const targets = [];
      for (const root of ctx.roots) targets.push(...(ctx.byDir.get(joinPath(root, ...segs)) ?? []));
      if (targets.length > 0) return { inRepo: true, targets };
      // `import a.b.C.*` (nested types of a class) falls through to the class.
    }
    for (let k = segs.length; k >= 1; k--) {
      const rel = `${segs.slice(0, k).join('/')}.java`;
      const targets = ctx.roots.map((root) => joinPath(root, rel)).filter((p) => ctx.paths.has(p));
      if (targets.length > 0) return { inRepo: true, targets };
    }
    return { inRepo: true, targets: [] };
  },
});
