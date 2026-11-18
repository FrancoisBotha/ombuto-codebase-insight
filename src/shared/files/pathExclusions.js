// Path exclusion patterns (epic 15 §3, FR-093): a small gitignore-like
// subset with no dependency.
//
// - `folder/` excludes that folder and everything under it, anchored at the
//   repo root (`.ombutocode/`, `tools/legacy/`).
// - A pattern containing `/` is anchored at the repo root. `*` matches within
//   one path segment, `**` across segments, `?` one character.
// - A pattern without `/` matches the file name at any depth (`*.min.js`).
// - Matching is case-sensitive and uses `/` separators.
//
// Pure module: shared by main (the exclusions store) and the worker (Extract
// files / Extract history).

const DRIVE_LETTER = /^[A-Za-z]:/;

function toSlashes(value) {
  return String(value).replace(/\\/g, '/');
}

/**
 * Normalises one user-typed pattern.
 *
 * @param {unknown} input
 * @returns {{ok: true, pattern: string} | {ok: false, message: string}}
 */
export function normalisePattern(input) {
  if (typeof input !== 'string') {
    return { ok: false, message: 'Pattern must be text.' };
  }
  let pattern = toSlashes(input.trim());
  if (pattern === '') {
    return { ok: false, message: 'Pattern is empty.' };
  }
  if (DRIVE_LETTER.test(pattern) || pattern.startsWith('//')) {
    return {
      ok: false,
      message: `"${input.trim()}" is an absolute path. Use a path relative to the repository root.`,
    };
  }

  const isFolder = pattern.endsWith('/');
  const segments = pattern.split('/').filter((s) => s !== '' && s !== '.');
  if (segments.includes('..')) {
    return {
      ok: false,
      message: `"${input.trim()}" contains "..". Patterns must stay inside the repository.`,
    };
  }
  if (segments.length === 0) {
    return { ok: false, message: 'Pattern is empty.' };
  }

  pattern = segments.join('/') + (isFolder ? '/' : '');
  return { ok: true, pattern };
}

/**
 * Normalises a list: invalid entries are dropped, duplicates removed, and the
 * first-seen order kept.
 *
 * @param {unknown} list
 * @returns {string[]}
 */
export function normalisePatterns(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const result = normalisePattern(item);
    if (!result.ok || seen.has(result.pattern)) continue;
    seen.add(result.pattern);
    out.push(result.pattern);
  }
  return out;
}

const escapeRegex = (ch) => ch.replace(/[.+^${}()|[\]\\*?]/g, '\\$&');

/** Converts a normalised glob (no trailing '/') to a regex source, unanchored. */
function globToRegexSource(glob) {
  let source = '';
  let i = 0;
  while (i < glob.length) {
    const ch = glob[i];
    if (ch === '*' && glob[i + 1] === '*') {
      const atSegmentStart = i === 0 || glob[i - 1] === '/';
      const next = glob[i + 2];
      if (atSegmentStart && next === '/') {
        // `**/` — zero or more whole segments.
        source += '(?:.*/)?';
        i += 3;
        continue;
      }
      // `**` anywhere else (including a trailing `/**`) — anything.
      source += '.*';
      i += 2;
      continue;
    }
    if (ch === '*') {
      source += '[^/]*';
    } else if (ch === '?') {
      source += '[^/]';
    } else {
      source += escapeRegex(ch);
    }
    i += 1;
  }
  return source;
}

/** Compiles one normalised pattern to a predicate over a normalised path. */
function compile(pattern) {
  if (pattern.endsWith('/')) {
    const re = new RegExp(`^${globToRegexSource(pattern.slice(0, -1))}(?:/.*)?$`);
    return (path) => re.test(path);
  }
  const re = new RegExp(`^${globToRegexSource(pattern)}$`);
  if (pattern.includes('/')) {
    return (path) => re.test(path);
  }
  return (path) => re.test(path.slice(path.lastIndexOf('/') + 1));
}

function normalisePath(repoRelativePath) {
  let path = toSlashes(repoRelativePath).replace(/\/{2,}/g, '/');
  while (path.startsWith('./')) path = path.slice(2);
  while (path.startsWith('/')) path = path.slice(1);
  return path;
}

/**
 * Builds a matcher for a list of patterns. Invalid patterns are ignored.
 *
 * @param {unknown} patterns
 * @returns {(repoRelativePath: string) => boolean}  true when the path is excluded
 */
export function createPathMatcher(patterns) {
  const tests = normalisePatterns(patterns).map(compile);
  if (tests.length === 0) return () => false;
  return (repoRelativePath) => {
    const path = normalisePath(repoRelativePath);
    if (path === '') return false;
    return tests.some((test) => test(path));
  };
}

/**
 * A stable string for comparing two pattern lists regardless of order,
 * spelling (`\` vs `/`, leading `./`) or duplicates.
 *
 * @param {unknown} patterns
 * @returns {string}
 */
export function exclusionsKey(patterns) {
  const sorted = normalisePatterns(patterns).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify(sorted);
}
