// conan.lock parser (CCPP-009, epic 53 FR-262). Conan 2 lockfiles, read as
// JSON text; Conan is never run.
//
// Layout: `{ "version": "0.5", "requires": [...], "build_requires": [...],
// "python_requires": [...], "config_requires": [...] }`. Each item is a
// recipe reference `name/version[@user/channel][#revision[%timestamp]]`.
//
// Entries:
//   - Every reference in requires, build_requires and python_requires is
//     listed by name and version; user/channel, revision and timestamp are
//     dropped (OSV ConanCenter is queried by name and version).
//   - build_requires (tool requires) and python_requires are build-time only,
//     so they are dev; a package also in requires is not (finaliseEntries).
//   - Direct packages come from the sibling conanfile: the [requires],
//     [tool_requires], [build_requires] and [test_requires] sections of
//     conanfile.txt, or literal string references in conanfile.py (the
//     `requires = ...`, `tool_requires = ...`, `build_requires = ...` and
//     `test_requires = ...` attributes and `self.requires("...")`-style calls).
//     References built at run time (f-strings, variables) are not read. With no
//     conanfile nothing is direct: the lockfile does not record it.
//   - Conan 1 lockfiles (a `graph_lock` object) are not supported and throw.
import { finaliseEntries } from './common.js';

const SECTIONS = Object.freeze([
  { key: 'requires', dev: false },
  { key: 'build_requires', dev: true },
  { key: 'python_requires', dev: true },
]);
const TXT_SECTIONS = new Set(['requires', 'tool_requires', 'build_requires', 'test_requires']);
const PY_KINDS = 'requires|tool_requires|build_requires|test_requires';
const PY_ATTRIBUTE = new RegExp(`^\\s*(?:${PY_KINDS})\\s*=\\s*`);
const PY_CALL = new RegExp(`\\bself\\.(?:${PY_KINDS})\\(\\s*(?:"([^"\\n]*)"|'([^'\\n]*)')`, 'g');
const PY_STRING = /(?<![A-Za-z_])(?:"([^"\n]*)"|'([^'\n]*)')/g;

/**
 * Splits a Conan recipe reference.
 *
 * @param {string} ref  `name/version[@user/channel][#rev[%timestamp]]`
 * @returns {{name: string, version: string}|null}  null when it is not a reference
 */
export function conanReference(ref) {
  const m = /^\s*([^/\s@#%]+)\/([^@#%\s]+)/.exec(String(ref ?? ''));
  return m ? { name: m[1], version: m[2] } : null;
}

/** The package name of a conanfile reference (`fmt/[>=10 <11]`, `zlib/1.3@u/c`); null if none. */
function referenceName(ref) {
  const m = /^\s*([^/\s@#%[\]]+)\//.exec(String(ref ?? ''));
  return m ? m[1] : null;
}

/** Drops a Python `#` comment from a line, leaving `#` inside string literals. */
function stripPythonComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#') {
      return line.slice(0, i);
    }
  }
  return line;
}

function txtNames(text) {
  const names = new Set();
  let section = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (line === '') continue;
    const header = /^\[([^\]]+)\]$/.exec(line);
    if (header) {
      section = header[1].trim();
      continue;
    }
    if (!TXT_SECTIONS.has(section)) continue;
    const name = referenceName(line);
    if (name) names.add(name);
  }
  return names;
}

function pyNames(text) {
  const names = new Set();
  const lines = String(text).split(/\r?\n/).map(stripPythonComment);
  const add = (ref) => {
    const name = referenceName(ref);
    if (name) names.add(name);
  };

  for (let i = 0; i < lines.length; i++) {
    const attr = PY_ATTRIBUTE.exec(lines[i]);
    if (!attr) continue;
    // The attribute's value: one line, or up to the bracket that closes it.
    let value = lines[i].slice(attr[0].length);
    let depth = 0;
    const balance = (s) => {
      for (const c of s.replace(/"[^"\n]*"|'[^'\n]*'/g, '')) {
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
      }
    };
    balance(value);
    while (depth > 0 && i + 1 < lines.length) {
      i++;
      value += `\n${lines[i]}`;
      balance(lines[i]);
    }
    for (const m of value.matchAll(PY_STRING)) add(m[1] ?? m[2]);
  }
  for (const m of lines.join('\n').matchAll(PY_CALL)) add(m[1] ?? m[2]);
  return names;
}

/**
 * The package names a conanfile declares itself.
 *
 * @param {string|null|undefined} text  conanfile.txt or conanfile.py content
 * @param {string|null|undefined} fileName  'conanfile.txt' | 'conanfile.py'; when missing a `[requires]`-style
 *        header means conanfile.txt
 * @returns {Set<string>}
 */
export function conanManifestNames(text, fileName) {
  if (typeof text !== 'string' || text.trim() === '') return new Set();
  const isPython = fileName ? /\.py$/i.test(fileName) : !/^\s*\[[a-z_]+\]\s*$/m.test(text);
  return isPython ? pyNames(text) : txtNames(text);
}

/**
 * @param {string} text  conan.lock content
 * @param {{path?: string, manifestText?: string|null, manifestName?: string|null}} [options]
 *        manifestText: the sibling conanfile.txt or conanfile.py; manifestName: which one it is
 * @returns {import('./common.js').LockfileEntry[]}
 * @throws {Error} on malformed JSON, a non-object, a section that is not a list, or a Conan 1 lockfile
 */
export function parseConanLock(text, { manifestText = null, manifestName = null } = {}) {
  let lock;
  try {
    lock = JSON.parse(String(text ?? '').replace(/^﻿/, ''));
  } catch (err) {
    throw new Error(`conan.lock: not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (lock === null || typeof lock !== 'object' || Array.isArray(lock)) throw new Error('conan.lock: not a JSON object');
  if (lock.graph_lock !== undefined) throw new Error('conan.lock: Conan 1 lockfiles are not supported');

  const direct = conanManifestNames(manifestText, manifestName);
  const entries = [];
  for (const { key, dev } of SECTIONS) {
    const list = lock[key];
    if (list === undefined || list === null) continue;
    if (!Array.isArray(list)) throw new Error(`conan.lock: "${key}" is not a list`);
    for (const item of list) {
      const ref = conanReference(item);
      if (!ref) continue;
      entries.push({ package: ref.name, version: ref.version, isDirect: direct.has(ref.name), isDev: dev });
    }
  }
  return finaliseEntries(entries);
}
