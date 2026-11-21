// TS/JS program mains from package.json (FLOW-001, FR-167). A package.json
// (outside node_modules) names its package's entry files:
//   package_main     `main`
//   package_bin      `bin`: a string (labelled after the package name,
//                    without its scope) or an object of command → file
//   package_exports  `exports`: a string, or an object of subpaths (`.`,
//                    `./utils`) and conditions (`import`, `require`,
//                    `node`, ...) at any depth, and arrays of fallbacks.
//                    `types` conditions, `.d.ts` files, `*` patterns and
//                    null (blocked) subpaths are not entries
//   electron_main    `main` when the package depends on `electron`
//                    (dependencies, devDependencies or
//                    optionalDependencies): Electron's main-process entry,
//                    `index.js` when `main` is absent (Electron's default).
//                    It replaces package_main.
// A file named twice (main and exports `.` -> the same file) is one entry
// point: the first rule above that names it wins.
//
// Cross-file by nature: the rows are written on the PACKAGE.JSON blob, with
// handlerText the entry file's path relative to the package.json folder
// (a leading `./` removed, nothing else resolved). Transform joins it to the
// package.json's path and resolves it against the commit's files like Node
// would (extension and index probing). Rows on the JS blob itself could not
// work: blob rows are reused by content, so a package.json change would never
// re-parse the files it names.
//
// TOP-LEVEL CODE CHOICE (criterion: synthetic caller or import fallback):
// the handler is the entry file's top-level code, and these entry points are
// marked for IMPORT-LEVEL FALLBACK (handlerSymbolIndex null). A synthetic
// caller would have to be added to every JS/TS file (any file can be an
// entry, and only package.json knows which), adding a symbol per file for
// every symbol consumer to filter out; and an entry file's top level is
// mostly imports and wiring (require, app setup, Electron's app.whenReady),
// which the import graph follows.

const KEY_ORDER = ['main', 'bin', 'exports'];
const DECLARATION_FILE = /\.d\.[cm]?ts$/i;

function isPackageJsonPath(p) {
  return (p === 'package.json' || p.endsWith('/package.json')) && !/(^|\/)node_modules\//.test(p);
}

/** The target as written, without a leading `./`; null when it is not an entry file. */
function normaliseTarget(value) {
  if (typeof value !== 'string') return null;
  let t = value.trim().replace(/\\/g, '/');
  while (t.startsWith('./')) t = t.slice(2);
  if (t === '' || t === '.' || t.includes('*') || DECLARATION_FILE.test(t) || t.startsWith('/')) return null;
  return t;
}

function dependsOnElectron(pkg) {
  return ['dependencies', 'devDependencies', 'optionalDependencies'].some(
    (k) => pkg[k] && typeof pkg[k] === 'object' && Object.prototype.hasOwnProperty.call(pkg[k], 'electron'),
  );
}

/** Line (1-based) of the first line containing `needle` at or after `fromLine`, or null. */
function lineContaining(lines, needle, fromLine = 1) {
  for (let i = Math.max(0, fromLine - 1); i < lines.length; i++) if (lines[i].includes(needle)) return i + 1;
  return null;
}

/** String leaves of an `exports` value as [subpath, target]. */
function exportTargets(value, subpath = '.', out = []) {
  if (typeof value === 'string') out.push([subpath, value]);
  else if (Array.isArray(value)) for (const v of value) exportTargets(v, subpath, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('.')) exportTargets(v, k, out);
      else if (k !== 'types' && k !== 'typings') exportTargets(v, subpath, out);
    }
  }
  return out;
}

/**
 * Entry points a package.json blob names. Never throws: text that is not a
 * JSON object yields none.
 *
 * @param {{ text: string|null, paths?: string[] }} args  the blob's text and paths
 * @returns {Array<{kind: 'main', rule: string, label: string, handlerSymbolIndex: null, handlerText: string, line: number}>}
 */
export function extractPackageJsonEntryPoints({ text, paths = [] }) {
  if (typeof text !== 'string' || !paths.some(isPackageJsonPath)) return [];
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    return [];
  }
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) return [];

  const lines = text.split('\n');
  const keyLine = Object.fromEntries(KEY_ORDER.map((k) => [k, lineContaining(lines, `"${k}"`) ?? 1]));
  const out = [];
  const seen = new Set();
  const add = (rule, label, raw, key) => {
    const target = normaliseTarget(raw);
    if (target === null || seen.has(target)) return;
    seen.add(target);
    const line = lineContaining(lines, JSON.stringify(raw), keyLine[key]) ?? keyLine[key];
    out.push({ kind: 'main', rule, label, handlerSymbolIndex: null, handlerText: target, line });
  };

  if (dependsOnElectron(pkg)) {
    const main = typeof pkg.main === 'string' ? pkg.main : 'index.js';
    add('electron_main', 'Electron main', main, 'main');
  } else {
    add('package_main', 'main', pkg.main, 'main');
  }

  if (typeof pkg.bin === 'string') {
    const name = typeof pkg.name === 'string' && pkg.name !== '' ? pkg.name.replace(/^@[^/]+\//, '') : 'bin';
    add('package_bin', `bin ${name}`, pkg.bin, 'bin');
  } else if (pkg.bin && typeof pkg.bin === 'object') {
    for (const [name, file] of Object.entries(pkg.bin)) add('package_bin', `bin ${name}`, file, 'bin');
  }

  for (const [subpath, file] of exportTargets(pkg.exports)) {
    if (subpath.includes('*') || subpath === './package.json') continue;
    add('package_exports', `exports ${subpath}`, file, 'exports');
  }
  return out;
}
