// Import resolver for Rust (MODST-002, FR-035). Paths only — #[path]
// attributes and macros are not followed.
//
// Every file is a module with a "module folder" that holds its child modules:
//   lib.rs, main.rs, mod.rs, build.rs, and files directly in src/bin,
//   examples, tests or benches of a crate   → the file's own folder;
//   any other foo.rs                        → the sibling folder foo/.
// A child module `x` of module folder D is D/x.rs, else D/x/mod.rs.
// The crate of a file is the nearest folder C above it with a Cargo.toml;
// its root module folder is C/src, whose file is lib.rs (main.rs for
// C/src/main.rs itself, or when there is no lib.rs). Without a Cargo.toml
// the nearest folder holding lib.rs or main.rs stands in for C/src.
//
//   mod foo;          (kind 'mod', 'a::foo' inside inline modules) the child
//                     module of the file's folder: foo.rs / foo/mod.rs
//   crate::a::b       from the crate root, one child module per segment;
//   self::a::b        from the file's own module;
//   super::a          from the parent module, one folder up per `super`
//                     (climbing above the crate root is unresolved);
//   a::b              when `a` is a child module of the file (2018 relative
//                     path), as self::a::b; otherwise an external crate.
// Walking stops at the first segment that is not a module (a type, function
// or `*`), and the last module reached is the target: 'crate::cart::Cart' →
// cart.rs, 'crate::Thing' → lib.rs. std, core, alloc, crates.io crates,
// `::name` paths and `extern crate` are external and never stored.
import { dirOf, joinPath } from './pathUtils.js';

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });
const UNRESOLVED = Object.freeze({ inRepo: true, targets: [] });
const OWN_FOLDER_FILES = new Set(['lib.rs', 'main.rs', 'mod.rs', 'build.rs']);
const TARGET_FOLDERS = new Set(['examples', 'tests', 'benches']);

const baseOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const within = (dir, root) => root === '' || dir === root || dir.startsWith(`${root}/`);

export const rustResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>}} repo
   */
  createContext({ paths }) {
    const crateDirs = new Set();
    for (const p of paths) if (p === 'Cargo.toml' || p.endsWith('/Cargo.toml')) crateDirs.add(dirOf(p));
    return { paths, crateDirs };
  },

  /**
   * @param {{specifier: string, kind: string}} imp
   * @param {string} fromPath
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, fromPath, ctx) {
    const specifier = String(imp.specifier ?? '');
    if (imp.kind === 'extern_crate' || specifier === '') return NOT_IN_REPO;
    const { paths } = ctx;
    const child = (dir, seg) => {
      for (const p of [joinPath(dir, `${seg}.rs`), joinPath(dir, seg, 'mod.rs')]) if (p !== null && paths.has(p)) return p;
      return null;
    };
    const walk = (dir, file, segs, all = false) => {
      let d = dir;
      let f = file;
      for (const seg of segs) {
        const c = seg === '*' || seg === '' ? null : child(d, seg);
        if (!c) return all ? null : f;
        f = c;
        d = joinPath(d, seg);
      }
      return f;
    };

    const fromDir = dirOf(fromPath);
    const parentDir = fromDir === '' ? null : dirOf(fromDir);
    const ownFolder =
      OWN_FOLDER_FILES.has(baseOf(fromPath)) ||
      fromDir === 'src/bin' ||
      fromDir.endsWith('/src/bin') ||
      (TARGET_FOLDERS.has(baseOf(fromDir)) && parentDir !== null && ctx.crateDirs.has(parentDir));
    const modDir = ownFolder ? fromDir : fromPath.slice(0, -3);
    const segs = specifier.split('::');
    const done = (file) => (file ? { inRepo: true, targets: [file] } : UNRESOLVED);

    if (imp.kind === 'mod') return done(walk(modDir, null, segs, true));

    const crate = () => {
      const ancestors = [];
      for (let d = fromDir; ; d = dirOf(d)) {
        ancestors.push(d);
        if (d === '') break;
      }
      const crateDir = ancestors.find((d) => ctx.crateDirs.has(d));
      const srcDir =
        crateDir !== undefined
          ? joinPath(crateDir, 'src')
          : ancestors.find((d) => paths.has(joinPath(d, 'lib.rs')) || paths.has(joinPath(d, 'main.rs')));
      if (srcDir === undefined) return null;
      const lib = joinPath(srcDir, 'lib.rs');
      const main = joinPath(srcDir, 'main.rs');
      const rootFile = fromPath === main ? main : paths.has(lib) ? lib : paths.has(main) ? main : null;
      return { srcDir, rootFile };
    };

    switch (segs[0]) {
      case 'crate': {
        const c = crate();
        return c && c.rootFile ? done(walk(c.srcDir, c.rootFile, segs.slice(1))) : UNRESOLVED;
      }
      case 'self':
        return done(walk(modDir, fromPath, segs.slice(1)));
      case 'super': {
        const c = crate();
        let dir = modDir;
        let i = 0;
        for (; segs[i] === 'super'; i++) {
          if (dir === '') return UNRESOLVED;
          dir = dirOf(dir);
        }
        if (c && !within(dir, c.srcDir)) return UNRESOLVED;
        const file = c && dir === c.srcDir ? c.rootFile : child(dirOf(dir), baseOf(dir));
        return file ? done(walk(dir, file, segs.slice(i))) : UNRESOLVED;
      }
      default:
        if (segs[0] !== '' && child(modDir, segs[0])) return done(walk(modDir, fromPath, segs));
        return NOT_IN_REPO;
    }
  },
});
