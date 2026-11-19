// Deny-list check for the outbound guard (GUARD-001, FR-071).
//
// Flags user-defined terms (case-insensitive substring match) and paths.
// A deny-listed path matches any path-like token in the payload whose
// normalised form (forward slashes, no leading ./, case-insensitive) contains
// the deny path on segment boundaries: "internal/billing" matches
// "src\Internal\Billing\tax.js" but not "internal/billingsystem". Deny paths
// may use * (within one segment) and ** (any number of segments).

/** Normalise a path: backslashes to /, collapse repeats, drop leading ./ and trailing /. */
export function normalizeDenyPath(value) {
  return String(value)
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/{2,}/g, '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+$/, '');
}

const escapeRegex = (s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');

/** Compile a normalised deny path (with * and ** wildcards) to a segment-anchored regex. */
function pathMatcher(denyPath) {
  let body = '';
  for (let i = 0; i < denyPath.length; ) {
    if (denyPath.startsWith('**/', i)) {
      body += '(?:.*/)?';
      i += 3;
    } else if (denyPath.startsWith('**', i)) {
      body += '.*';
      i += 2;
    } else if (denyPath[i] === '*') {
      body += '[^/]*';
      i += 1;
    } else {
      body += escapeRegex(denyPath[i]);
      i += 1;
    }
  }
  return new RegExp(`(?:^|/)${body}(?:/|$)`, 'i');
}

// Runs of characters that can make up a path (including Windows drive colons).
const PATH_TOKEN = /[A-Za-z0-9_.~$@+%:\\/-]+/g;
const TRAILING_PUNCT = /[.,:;]+$/;

/**
 * Detect deny-listed terms and paths in `text`.
 * Returns [{ rule: 'term' | 'path', type, start, end, entry }] in text order,
 * where `entry` is the deny-list entry that matched.
 *
 * @param {string} text
 * @param {{ terms?: string[], paths?: string[] }} denyList
 */
export function detectDenyList(text, { terms = [], paths = [] } = {}) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const found = [];

  for (const raw of Array.isArray(terms) ? terms : []) {
    if (typeof raw !== 'string') continue;
    const term = raw.trim();
    if (!term) continue;
    for (const m of text.matchAll(new RegExp(escapeRegex(term).replace(/\*/g, '\\*'), 'giu'))) {
      found.push({ rule: 'term', type: 'term', start: m.index, end: m.index + m[0].length, entry: term });
    }
  }

  const matchers = (Array.isArray(paths) ? paths : [])
    .filter((p) => typeof p === 'string')
    .map(normalizeDenyPath)
    .filter(Boolean)
    .map((p) => ({ entry: p, regex: pathMatcher(p) }));
  if (matchers.length > 0) {
    for (const m of text.matchAll(PATH_TOKEN)) {
      const token = m[0].replace(TRAILING_PUNCT, '');
      if (!token) continue;
      const normalised = normalizeDenyPath(token);
      const hit = matchers.find((x) => x.regex.test(normalised));
      if (hit) found.push({ rule: 'path', type: 'path', start: m.index, end: m.index + token.length, entry: hit.entry });
    }
  }

  return found.sort((a, b) => a.start - b.start || b.end - a.end);
}
