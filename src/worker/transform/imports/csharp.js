// Import resolver for C# (MODST-002, FR-035).
//
// C# usings name namespaces (or types), not files, so resolution follows the
// folder convention: a namespace lives in the folder whose path ends with the
// namespace's trailing segments. Folder names are split on '/' and '.', so
// both src/Acme/Core/Models and src/Acme.Core/Models match Acme.Core.Models.
//
// Every .cs file's declared namespaces (`namespace X;` / `namespace X {`) are
// read once per commit. For a using of namespace N:
//   1. if N is declared in the repo, the files declaring N are grouped by
//      folder and the folders sharing the longest trailing-segment match with
//      N (at least the last segment) win; their N-declaring files are the
//      targets. If no folder matches, the import is unresolved — the folder is
//      never guessed from where the declaring files happen to be.
//   2. otherwise, if N = P.T where P is declared (using static P.T /
//      using X = P.T), P's folder is found as in 1 and T.cs in it is the
//      target, or all of P's files there when T has no file of its own.
//   3. otherwise, if some declared namespace starts with 'N.', the import is
//      in repo but unresolved (a namespace with no types of its own).
//   4. anything else (System.*, Microsoft.*, NuGet packages) is external.
import { dirOf } from './pathUtils.js';

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });
const NAMESPACE_RE = /\bnamespace\s+(@?[A-Za-z_][\w.@\s]*?)\s*[;{]/g;

const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, ' ');

/** Number of trailing segments `folder` shares with namespace `segs`. */
function suffixMatch(folder, segs) {
  const parts = folder.split(/[/.]/).filter(Boolean);
  let n = 0;
  while (n < parts.length && n < segs.length && parts[parts.length - 1 - n] === segs[segs.length - 1 - n]) n++;
  return n;
}

/** The files of namespace `ns` in its best-matching folder(s), as [folder, files] pairs. */
function namespaceFolders(ns, ctx) {
  const files = ctx.byNamespace.get(ns) ?? [];
  const segs = ns.split('.');
  const byFolder = new Map();
  for (const f of files) {
    const d = dirOf(f);
    if (!byFolder.has(d)) byFolder.set(d, []);
    byFolder.get(d).push(f);
  }
  let best = 0;
  let out = [];
  for (const [folder, fs] of byFolder) {
    const n = suffixMatch(folder, segs);
    if (n === 0 || n < best) continue;
    if (n > best) {
      best = n;
      out = [];
    }
    out.push([folder, fs]);
  }
  return out;
}

export const csharpResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>, readText: (p: string) => string|null}} repo
   */
  createContext({ paths, readText }) {
    const byNamespace = new Map(); // namespace → .cs files declaring it
    for (const p of [...paths].sort()) {
      if (!p.endsWith('.cs')) continue;
      const text = withoutComments(readText(p) ?? '');
      for (const m of text.matchAll(NAMESPACE_RE)) {
        const ns = m[1].replace(/[\s@]/g, '');
        if (!byNamespace.has(ns)) byNamespace.set(ns, []);
        const list = byNamespace.get(ns);
        if (!list.includes(p)) list.push(p);
      }
    }
    return { byNamespace, namespaces: [...byNamespace.keys()] };
  },

  /**
   * @param {{specifier: string}} imp
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, _fromPath, ctx) {
    const ns = String(imp.specifier ?? '').replace(/^global::/, '');
    if (ns === '') return NOT_IN_REPO;
    if (ctx.byNamespace.has(ns)) {
      return { inRepo: true, targets: namespaceFolders(ns, ctx).flatMap(([, fs]) => fs) };
    }
    const dot = ns.lastIndexOf('.');
    const parent = dot === -1 ? null : ns.slice(0, dot);
    if (parent && ctx.byNamespace.has(parent)) {
      const typeName = ns.slice(dot + 1);
      const targets = [];
      for (const [folder, fs] of namespaceFolders(parent, ctx)) {
        const own = fs.filter((f) => f === `${folder === '' ? '' : `${folder}/`}${typeName}.cs`);
        targets.push(...(own.length > 0 ? own : fs));
      }
      return { inRepo: true, targets };
    }
    if (ctx.namespaces.some((d) => d.startsWith(`${ns}.`))) return { inRepo: true, targets: [] };
    return NOT_IN_REPO;
  },
});
