// Helpers shared by the import resolvers (MODST-001). Pure functions over
// repo-relative, forward-slash paths ('' is the repo root).

/** Parent folder of a repo path: 'src/a.ts' → 'src', 'a.ts' → ''. */
export function dirOf(p) {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
}

/**
 * Joins and normalises repo path segments, resolving '.' and '..'. Returns
 * null when the result would climb above the repo root.
 *
 * @param {...string} parts
 * @returns {string|null}
 */
export function joinPath(...parts) {
  const out = [];
  for (const part of parts) {
    if (!part) continue;
    for (const seg of part.split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') {
        if (out.length === 0) return null;
        out.pop();
      } else out.push(seg);
    }
  }
  return out.join('/');
}

/** Folders from `dir` up to the repo root, nearest first: 'a/b' → ['a/b', 'a', '']. */
export function ancestorsOf(dir) {
  const out = [];
  let d = dir;
  for (;;) {
    out.push(d);
    if (d === '') return out;
    d = dirOf(d);
  }
}

/** True when the path sits in a node_modules folder (never in-repo source). */
export function isInNodeModules(p) {
  return p === 'node_modules' || p.startsWith('node_modules/') || p.includes('/node_modules/');
}

/**
 * Parses JSON with comments and trailing commas (tsconfig.json /
 * jsconfig.json). Returns null when the text is not valid even then.
 *
 * @param {string|null} text
 * @returns {any}
 */
export function parseJsonc(text) {
  if (typeof text !== 'string') return null;
  let out = '';
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (ch === '"') {
      // Copy a string literal verbatim, honouring escapes.
      let j = i + 1;
      while (j < n && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') i++;
    } else if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end === -1 ? n : end + 2;
    } else {
      out += ch;
      i++;
    }
  }
  // Trailing commas before } or ] (strings are intact, so a lookahead is safe enough here).
  out = out.replace(/,(\s*[}\]])/g, '$1');
  try {
    return JSON.parse(out.replace(/^﻿/, ''));
  } catch {
    return null;
  }
}
