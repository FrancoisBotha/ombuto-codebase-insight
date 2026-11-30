// Include resolver for C and C++ (CCPP-004, FR-259). One resolver serves both
// languages, so a commit's C and C++ files share one context.
//
// Resolution:
//   #include "x.h"  (kind include)         1. relative to the including file's folder;
//                                           2. then against the include roots, in order;
//                                           3. otherwise in repo but unresolved, no edge.
//   #include <x.h>  (kind include_system)  against the include roots only; otherwise
//                                           external (system and third-party headers), no edge.
//
// Include roots, in order, deduplicated:
//   1. literal paths in include_directories / target_include_directories of the
//      committed CMakeLists.txt and *.cmake files, read root first and then by
//      path. A relative path is relative to the CMake file's folder;
//      ${PROJECT_SOURCE_DIR} expands to the repo root and
//      ${CMAKE_CURRENT_SOURCE_DIR} to the file's folder; a path with any other
//      variable, an absolute path or a generator expression other than
//      $<BUILD_INTERFACE:...> is skipped;
//   2. -I flags of the committed compile_commands.json files. Their paths are
//      usually absolute on the machine that generated them: the repo's location
//      there is found by matching each entry's `file` against the tree, and
//      flags outside it are skipped;
//   3. the conventional include/ and src/ folders and the repo root.
// Projects that compute include paths in other variables or at configure time
// resolve fewer includes; those show as unresolved, never as wrong edges.
//
// Header pairing: a header and its implementation with the same stem
// (x.h ↔ x.c / x.cpp ...) in the same folder, or in sibling include/ and src/
// folders, are paired (pairHeadersWithSources, also on the context as
// `headerPairs`) for test mapping and dead code. A pair is not an import edge.
import { dirOf, joinPath } from './pathUtils.js';

const NOT_IN_REPO = Object.freeze({ inRepo: false, targets: [] });
const UNRESOLVED = Object.freeze({ inRepo: true, targets: [] });

const HEADER_EXTENSIONS = ['.h', '.hh', '.hpp', '.hxx', '.h++', '.inl', '.ipp', '.tpp'];
const SOURCE_EXTENSIONS = ['.c', '.cc', '.cpp', '.cxx', '.c++'];
const CONVENTIONAL_ROOTS = ['include', 'src', ''];

const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const isCMakeFile = (p) => baseName(p) === 'CMakeLists.txt' || p.toLowerCase().endsWith('.cmake');
const isCompileCommands = (p) => baseName(p) === 'compile_commands.json';
const depth = (p) => p.split('/').length;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// ── CMake ─────────────────────────────────────────────────────────────────

const CMAKE_COMMAND_RE = /\b(include_directories|target_include_directories)\s*\(/gi;
const INCLUDE_DIRECTORIES_KEYWORDS = new Set(['AFTER', 'BEFORE', 'SYSTEM']);
const TARGET_KEYWORDS = new Set(['AFTER', 'BEFORE', 'SYSTEM', 'PUBLIC', 'PRIVATE', 'INTERFACE']);

/** CMake text with `#` line comments removed (quoted strings kept). */
function stripCMakeComments(text) {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === '\\') out += text[++i] ?? '';
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else out += ch;
  }
  return out;
}

/** Arguments of the command whose `(` is at `open`, up to the matching `)`. */
function cmakeArgs(text, open) {
  const args = [];
  let i = open + 1;
  let level = 0;
  let current = '';
  let started = false;
  const flush = () => {
    if (started) args.push(current);
    current = '';
    started = false;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      started = true;
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') i++;
        current += text[i] ?? '';
        i++;
      }
      i++;
      continue;
    }
    if (ch === '$' && text[i + 1] === '<') {
      // A generator expression is one argument, nested <...> included.
      started = true;
      let gen = 0;
      while (i < text.length) {
        current += text[i];
        if (text[i] === '<') gen++;
        else if (text[i] === '>' && --gen === 0) break;
        i++;
      }
      i++;
      continue;
    }
    if (ch === '(') level++;
    if (ch === ')') {
      if (level === 0) break;
      level--;
    }
    if (/\s/.test(ch)) flush();
    else {
      started = true;
      current += ch;
    }
    i++;
  }
  flush();
  return args;
}

/** A CMake path argument as a repo folder, or null when it is skipped. */
function cmakePathToRepo(arg, cmakeDir) {
  let value = arg.trim();
  const gen = /^\$<BUILD_INTERFACE:(.*)>$/.exec(value);
  if (gen) value = gen[1].trim();
  if (value === '' || value.includes('$<')) return null;
  let base = cmakeDir;
  let rest = value;
  const lead = /^\$\{(PROJECT_SOURCE_DIR|CMAKE_CURRENT_SOURCE_DIR)\}/.exec(value);
  if (lead) {
    base = lead[1] === 'PROJECT_SOURCE_DIR' ? '' : cmakeDir;
    rest = value.slice(lead[0].length);
    if (rest !== '' && !rest.startsWith('/')) return null;
  }
  if (rest.includes('${') || rest.includes('$ENV{')) return null;
  if (!lead && (rest.startsWith('/') || /^[A-Za-z]:[\\/]/.test(rest))) return null;
  return joinPath(base, rest.replace(/\\/g, '/'));
}

/**
 * Literal include folders of one CMake file, in order of appearance, as repo
 * paths ('' is the repo root).
 *
 * @param {string|null} text
 * @param {string} cmakePath   repo path of the CMakeLists.txt / *.cmake file
 * @returns {string[]}
 */
export function cmakeIncludeDirs(text, cmakePath) {
  if (typeof text !== 'string') return [];
  const src = stripCMakeComments(text);
  const cmakeDir = dirOf(cmakePath);
  const out = [];
  CMAKE_COMMAND_RE.lastIndex = 0;
  let m;
  while ((m = CMAKE_COMMAND_RE.exec(src)) !== null) {
    const isTarget = m[1].toLowerCase() === 'target_include_directories';
    const args = cmakeArgs(src, m.index + m[0].length - 1);
    const keywords = isTarget ? TARGET_KEYWORDS : INCLUDE_DIRECTORIES_KEYWORDS;
    for (const arg of isTarget ? args.slice(1) : args) {
      if (keywords.has(arg.toUpperCase())) continue;
      const dir = cmakePathToRepo(arg, cmakeDir);
      if (dir !== null) out.push(dir);
    }
  }
  return out;
}

// ── compile_commands.json ─────────────────────────────────────────────────

const isAbsolute = (p) => p.startsWith('/') || /^[A-Za-z]:\//.test(p);

/** Normalises an absolute path (forward slashes, '.' and '..' resolved). */
function normAbs(p) {
  const drive = /^[A-Za-z]:/.exec(p)?.[0] ?? '';
  const out = [];
  for (const seg of p.slice(drive.length).split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return `${drive}/${out.join('/')}`;
}

/** Splits a shell command line into arguments (quotes honoured). */
function splitCommand(command) {
  const out = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(command)) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/** The -I paths of an argument list, in order. */
function includeFlags(args) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-I') {
      if (i + 1 < args.length) out.push(args[++i]);
    } else if (a.startsWith('-I')) out.push(a.slice(2));
  }
  return out;
}

/** The absolute folder the repo sat in for an entry whose absolute file is `file`. */
function repoRootFor(file, paths) {
  const segs = file.split('/');
  // segs[0] is '' or the drive; the shortest prefix whose remainder is a tree path wins.
  for (let i = 1; i < segs.length; i++) {
    if (paths.has(segs.slice(i).join('/'))) return segs.slice(0, i).join('/') || '/';
  }
  return null;
}

/**
 * -I folders of one compile_commands.json, in order of appearance, as repo
 * paths. Flags outside the repo, and every flag of an unreadable file, are
 * skipped.
 *
 * @param {string|null} text
 * @param {string} ccPath   repo path of the compile_commands.json
 * @param {Set<string>} paths   every path in the commit's tree
 * @returns {string[]}
 */
export function compileCommandsIncludeDirs(text, ccPath, paths) {
  let entries;
  try {
    entries = JSON.parse(String(text ?? '').replace(/^﻿/, ''));
  } catch {
    return [];
  }
  if (!Array.isArray(entries)) return [];
  const out = [];
  let lastRoot = null;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const slash = (s) => String(s ?? '').replace(/\\/g, '/');
    const directory = slash(entry.directory);
    const absDir = isAbsolute(directory) ? normAbs(directory) : null;
    const absFile = (f) => {
      const p = slash(f);
      if (isAbsolute(p)) return normAbs(p);
      return absDir ? normAbs(`${absDir}/${p}`) : null;
    };
    const file = absFile(entry.file);
    const root = (file && repoRootFor(file, paths)) ?? lastRoot;
    if (root) lastRoot = root;
    const args = Array.isArray(entry.arguments) ? entry.arguments.map(String) : typeof entry.command === 'string' ? splitCommand(entry.command) : [];
    for (const flag of includeFlags(args)) {
      const p = slash(flag).trim();
      if (p === '') continue;
      let dir = null;
      const abs = isAbsolute(p) ? normAbs(p) : absDir ? normAbs(`${absDir}/${p}`) : null;
      if (abs && root) {
        const prefix = root.endsWith('/') ? root : `${root}/`;
        if (abs === root) dir = '';
        else if (abs.startsWith(prefix)) dir = abs.slice(prefix.length);
      } else if (!abs) {
        dir = joinPath(dirOf(ccPath), p);
      }
      if (dir !== null && !out.includes(dir)) out.push(dir);
    }
  }
  return out;
}

// ── Include roots ─────────────────────────────────────────────────────────

/**
 * The commit's include roots, in resolution order (see the header comment).
 *
 * @param {{paths: Set<string>, readText: (p: string) => string|null}} repo
 * @returns {string[]}
 */
export function includeRoots({ paths, readText }) {
  const cmakeFiles = [];
  const ccFiles = [];
  for (const p of paths) {
    if (isCMakeFile(p)) cmakeFiles.push(p);
    else if (isCompileCommands(p)) ccFiles.push(p);
  }
  const byRootFirst = (a, b) => depth(a) - depth(b) || cmp(a, b);
  cmakeFiles.sort(byRootFirst);
  ccFiles.sort(byRootFirst);
  const roots = [];
  const seen = new Set();
  const add = (d) => {
    if (d === null || seen.has(d)) return;
    seen.add(d);
    roots.push(d);
  };
  for (const p of cmakeFiles) for (const d of cmakeIncludeDirs(readText(p), p)) add(d);
  for (const p of ccFiles) for (const d of compileCommandsIncludeDirs(readText(p), p, paths)) add(d);
  for (const d of CONVENTIONAL_ROOTS) add(d);
  return roots;
}

// ── Header pairing ────────────────────────────────────────────────────────

const extOf = (p) => {
  const name = baseName(p);
  const i = name.lastIndexOf('.');
  return i <= 0 ? '' : name.slice(i).toLowerCase();
};
const stemOf = (p) => {
  const name = baseName(p);
  const i = name.lastIndexOf('.');
  return i <= 0 ? name : name.slice(0, i);
};

/**
 * Folders where a header in `dir` may find its implementation, nearest
 * first: the same folder, then the sibling src/ folder of an include/ folder
 * on the path (include/x → src/x, and include/<project>/x → src/x).
 */
function sourceFoldersFor(dir) {
  const out = [dir];
  const segs = dir === '' ? [] : dir.split('/');
  for (let i = segs.length - 1; i >= 0; i--) {
    if (segs[i] !== 'include') continue;
    const before = segs.slice(0, i);
    const after = segs.slice(i + 1);
    out.push([...before, 'src', ...after].join('/'));
    if (after.length > 0) out.push([...before, 'src', ...after.slice(1)].join('/'));
  }
  return [...new Set(out)];
}

/**
 * Header ↔ implementation pairs of a tree, sorted by header. A header pairs
 * with at most one source: the first by folder (see sourceFoldersFor), then by
 * path. Not import edges.
 *
 * @param {Iterable<string>} paths
 * @returns {Array<{header: string, source: string}>}
 */
export function pairHeadersWithSources(paths) {
  const sources = new Map(); // folder \0 stem → sorted source paths
  const headers = [];
  for (const p of paths) {
    const ext = extOf(p);
    if (SOURCE_EXTENSIONS.includes(ext)) {
      const key = `${dirOf(p)}\0${stemOf(p)}`;
      if (!sources.has(key)) sources.set(key, []);
      sources.get(key).push(p);
    } else if (HEADER_EXTENSIONS.includes(ext)) headers.push(p);
  }
  for (const list of sources.values()) list.sort();
  headers.sort();
  const pairs = [];
  for (const header of headers) {
    const stem = stemOf(header);
    for (const folder of sourceFoldersFor(dirOf(header))) {
      const found = sources.get(`${folder}\0${stem}`);
      if (found) {
        pairs.push({ header, source: found[0] });
        break;
      }
    }
  }
  return pairs;
}

// ── Resolver ──────────────────────────────────────────────────────────────

export const cFamilyResolver = Object.freeze({
  /**
   * @param {{paths: Set<string>, readText: (p: string) => string|null}} repo
   */
  createContext(repo) {
    return { paths: repo.paths, roots: includeRoots(repo), headerPairs: pairHeadersWithSources(repo.paths) };
  },

  /**
   * @param {{specifier: string, kind: string}} imp
   * @returns {{inRepo: boolean, targets: string[]}}
   */
  resolve(imp, fromPath, ctx) {
    const specifier = String(imp.specifier ?? '').replace(/\\/g, '/');
    const system = imp.kind === 'include_system';
    if (specifier === '' || isAbsolute(specifier)) return system ? NOT_IN_REPO : UNRESOLVED;
    const found = (p) => p !== null && p !== '' && ctx.paths.has(p);
    if (!system) {
      const rel = joinPath(dirOf(fromPath), specifier);
      if (found(rel)) return { inRepo: true, targets: [rel] };
    }
    for (const root of ctx.roots) {
      const p = joinPath(root, specifier);
      if (found(p)) return { inRepo: true, targets: [p] };
    }
    return system ? NOT_IN_REPO : UNRESOLVED;
  },
});
