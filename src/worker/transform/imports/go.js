// Import resolver for Go (MODST-002, FR-035).
//
// Rule: every go.mod in the tree declares a module (`module example.com/shop`)
// rooted at the go.mod's folder. An import path P belongs to the module M
// with the longest module path such that P === M or P starts with 'M/'; the
// package folder is the module folder joined with the rest of P
// ('example.com/shop/internal/cart' in a go.mod at the repo root →
// 'internal/cart'). The targets are the .go files directly in that folder,
// _test.go files excluded (a package import never pulls in tests).
//
// A module-prefixed path whose folder holds no .go files is in repo but
// unresolved. Any other path — the standard library ('fmt', 'net/http'),
// third-party modules — is external, as is everything when the tree has no
// go.mod (GOPATH mode is not supported).
import { dirOf, joinPath } from './pathUtils.js';

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });
const MODULE_RE = /^\s*module\s+("([^"]+)"|`([^`]+)`|(\S+))/m;

/** The module path declared by go.mod text, or null. */
export function goModulePath(text) {
  if (typeof text !== 'string') return null;
  const m = MODULE_RE.exec(text.replace(/\/\/[^\n]*/g, ''));
  return m ? m[2] ?? m[3] ?? m[4] : null;
}

export const goResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>, readText: (p: string) => string|null}} repo
   */
  createContext({ paths, readText }) {
    const modules = [];
    const byDir = new Map(); // folder → non-test .go files directly in it
    for (const p of paths) {
      if (p === 'go.mod' || p.endsWith('/go.mod')) {
        const modulePath = goModulePath(readText(p));
        if (modulePath) modules.push({ dir: dirOf(p), modulePath });
      } else if (p.endsWith('.go') && !p.endsWith('_test.go')) {
        const d = dirOf(p);
        if (!byDir.has(d)) byDir.set(d, []);
        byDir.get(d).push(p);
      }
    }
    modules.sort((a, b) => b.modulePath.length - a.modulePath.length || (a.dir < b.dir ? -1 : 1));
    for (const files of byDir.values()) files.sort();
    return { modules, byDir };
  },

  /**
   * @param {{specifier: string}} imp
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, _fromPath, ctx) {
    const specifier = String(imp.specifier ?? '');
    const mod = ctx.modules.find((m) => specifier === m.modulePath || specifier.startsWith(`${m.modulePath}/`));
    if (!mod) return NOT_IN_REPO;
    const folder = joinPath(mod.dir, specifier.slice(mod.modulePath.length));
    return { inRepo: true, targets: folder === null ? [] : [...(ctx.byDir.get(folder) ?? [])] };
  },
});
