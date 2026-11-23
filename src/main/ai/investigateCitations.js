// Investigate citations (epic 36 TOOLS-007, FR-202).
//
// An Investigate answer cites two kinds of claim:
// - code claims cite lines, `[path:start-end]`, parsed and checked exactly as
//   in Ask (./citations.js): valid when the file is in the commit and the
//   lines exist in its blob;
// - data claims cite the step whose result they come from, `[step:N]` (the
//   parser also takes `[step 3]`, `[Step #3]`, `[steps:1,2]` and
//   `[step:1, step:2]`). A step citation is valid when step N exists and
//   every file path cited in the same sentence appears in that step's result
//   (as the tool returned it) or is a file of the analysed commit
//   (raw_tree_entry, the commit's files).
//
// The answer is split into claims (sentences, list items and lines). A claim
// that carries a citation is verified when at least one of its citations is
// valid; a claim whose citations are all invalid is marked unverified, as Ask
// keeps invalid citations marked invalid. Read-only.
import { formatCitation, normaliseCitationPath, parseCitations, validateCitationList } from './citations.js';

const STEP_RE = /\[\s*steps?\s*[:#]?\s*(\d+(?:\s*,\s*(?:steps?\s*[:#]?\s*)?\d+)*)\s*\]/gi;
// A repo path with an extension (src/a.js, Makefile.am), as the tool results give them.
const PATH_RE = /(?<![\w/\\.:-])`?((?:\.[\\/])?(?:[\w@+~-][\w@+~.-]*[\\/])*[\w@+~-][\w@+~-]*(?:\.[\w-]+)*\.[A-Za-z][\w]*)`?/g;

/** The claims' [start, end) offsets: one per sentence, and each line (list item) on its own. */
function claimSpans(text) {
  const spans = [];
  for (const m of text.matchAll(/[^\n]+/g)) {
    const line = m[0];
    // A sentence ends at '.', '!' or '?' followed by a space or the line end, so the dot in a.js doesn't split.
    let start = 0;
    for (const s of line.matchAll(/[.!?](?=\s+|$)/g)) {
      const end = s.index + 1;
      spans.push([m.index + start, m.index + end]);
      start = end;
    }
    if (start < line.length) spans.push([m.index + start, m.index + line.length]);
  }
  return spans.filter(([a, b]) => text.slice(a, b).trim() !== '');
}

/** Replaces each match range with spaces, so other parsers keep their offsets. */
function blank(text, ranges) {
  let out = text;
  for (const [a, b] of ranges) out = out.slice(0, a) + ' '.repeat(b - a) + out.slice(b);
  return out;
}

/**
 * Finds the step citations of an answer.
 *
 * @param {string} text
 * @returns {Array<{ordinal: number, seq: number, raw: string, index: number}>}
 */
export function parseStepCitations(text) {
  if (typeof text !== 'string' || text === '') return [];
  const out = [];
  for (const m of text.matchAll(STEP_RE)) {
    for (const n of m[1].match(/\d+/g)) out.push({ ordinal: out.length + 1, seq: Number(n), raw: m[0], index: m.index });
  }
  return out;
}

/** The answer text with step citations blanked out, so the code citation parser can't read `[step:3]` as a path. */
export function withoutStepCitations(text) {
  if (typeof text !== 'string') return '';
  return blank(text, [...text.matchAll(STEP_RE)].map((m) => [m.index, m.index + m[0].length]));
}

function pathsIn(text) {
  return [...new Set([...text.matchAll(PATH_RE)].map((m) => normaliseCitationPath(m[1])))];
}

function escapeLike(s) {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** True when `path` is a file of the commit, exactly or as the one file it is the end of. */
function inCommit(db, commitSha, path) {
  const rows = db
    .prepare(`SELECT path FROM raw_tree_entry WHERE commit_sha = ? AND (path = ? OR path LIKE ? ESCAPE '\\') LIMIT 2`)
    .all(commitSha, path, `%/${escapeLike(path)}`);
  return rows.some((r) => r.path === path) || rows.length === 1;
}

/**
 * Parses and validates every citation of an Investigate answer.
 *
 * @param {import('better-sqlite3').Database} db  any connection that reads raw_* (the AI service's)
 * @param {{answer: string, commitSha: string, steps: Array<{seq: number, resultText?: string|null}>}} opts
 *   steps: the investigation's tool calls; resultText is the result as the tool returned it
 * @returns {{citations: ReturnType<typeof validateCitationList>,
 *            stepCitations: Array<{ordinal: number, seq: number, raw: string, paths: string[], isValid: boolean, reason: string|null}>,
 *            claims: Array<{text: string, verified: boolean}>,
 *            unverified: boolean}}
 *   citations: the code citations (stored in ai_citation); stepCitations: the data claims' step citations;
 *   claims: the cited claims, each verified or not; unverified: no citation of the answer is valid
 */
export function validateInvestigateCitations(db, { answer, commitSha, steps = [] }) {
  const text = typeof answer === 'string' ? answer : '';
  const codeText = withoutStepCitations(text);
  const citations = validateCitationList(db, { commitSha, citations: parseCitations(codeText, []) });
  const bySeq = new Map(steps.map((s) => [s.seq, s]));
  const spans = claimSpans(text);
  const spanOf = (index) => spans.find(([a, b]) => index >= a && index < b) ?? [index, index];

  const commitCache = new Map();
  const isFile = (p) => {
    if (!commitCache.has(p)) commitCache.set(p, inCommit(db, commitSha, p));
    return commitCache.get(p);
  };

  const parsedSteps = parseStepCitations(text);
  const stepCitations = parsedSteps.map((c) => {
    const [a, b] = spanOf(c.index);
    const paths = pathsIn(withoutStepCitations(text.slice(a, b)));
    const step = bySeq.get(c.seq);
    if (!step) return { ordinal: c.ordinal, seq: c.seq, raw: c.raw, paths, isValid: false, reason: `there is no step ${c.seq}` };
    const result = typeof step.resultText === 'string' ? step.resultText : '';
    const missing = paths.filter((p) => !result.includes(p) && !isFile(p));
    return {
      ordinal: c.ordinal,
      seq: c.seq,
      raw: c.raw,
      paths,
      isValid: missing.length === 0,
      reason: missing.length === 0 ? null : `${missing.join(', ')} is not in step ${c.seq}'s result or the analysed files`,
    };
  });

  // Claims: each span with at least one citation; verified when one of them is valid.
  const located = [
    ...parsedSteps.map((c, i) => ({ at: c.index, isValid: stepCitations[i].isValid })),
    ...citations.map((c) => ({ at: codeText.indexOf(c.raw), isValid: c.isValid })).filter(({ at }) => at >= 0),
  ];
  const claims = [];
  for (const [a, b] of spans) {
    const inSpan = located.filter(({ at }) => at >= a && at < b);
    if (inSpan.length === 0) continue;
    claims.push({ text: text.slice(a, b).trim(), verified: inSpan.some((c) => c.isValid) });
  }

  const unverified = !citations.some((c) => c.isValid) && !stepCitations.some((c) => c.isValid);
  return { citations, stepCitations, claims, unverified };
}

const MAX_HINTS_PER_FILE = 3;
const MAX_HINTS = 12;

/**
 * Each object in a result that gives lines: {path, startLine, endLine, label, about}. path is the object's own path or
 * the nearest one above it; about is the outermost path above it (its row's: a chokepoint for its entry points).
 */
function linesIn(node, path, about, out) {
  if (Array.isArray(node)) {
    for (const item of node) linesIn(item, path, about, out);
    return out;
  }
  if (node === null || typeof node !== 'object') return out;
  const own = typeof node.path === 'string' && node.path !== '' ? node.path : path;
  const row = about ?? own;
  const start = Number.isInteger(node.startLine) ? node.startLine : Number.isInteger(node.line) ? node.line : null;
  if (own && start !== null && start > 0) {
    const end = Number.isInteger(node.endLine) && node.endLine >= start ? node.endLine : start;
    const label = typeof node.name === 'string' ? node.name : typeof node.label === 'string' ? node.label : null;
    out.push({ path: own, startLine: start, endLine: end, label, about: row });
  }
  for (const value of Object.values(node)) if (value !== null && typeof value === 'object') linesIn(value, own, row, out);
  return out;
}

/**
 * The line citations an answer could add for the files it names (TOOLS-008): for each named file, the lines a step's
 * result gives for it, its own (a finding's startLine and endLine, a function's lines) or those of its row (an entry
 * point a chokepoint dominates). Only lines whose path was sent to the model count, so a withheld step gives none.
 *
 * @param {string} answer
 * @param {Array<{seq: number, resultJson?: string|null, sentText?: string|null}>} steps
 * @returns {string[]} e.g. '[src/app.js:3] (GET /items, step 1)'
 */
export function investigateLineHints(answer, steps = []) {
  const named = pathsIn(withoutStepCitations(typeof answer === 'string' ? answer : ''));
  if (named.length === 0) return [];
  const matches = (p) => named.find((n) => p === n || p.endsWith(`/${n}`)) ?? null;
  const perFile = new Map();
  const hints = new Map();
  for (const step of steps) {
    const sent = typeof step.sentText === 'string' ? step.sentText : '';
    let result;
    try {
      result = JSON.parse(step.resultJson ?? '');
    } catch {
      continue;
    }
    for (const l of linesIn(result, null, null, [])) {
      const file = matches(l.path) ?? matches(l.about);
      if (file === null || !sent.includes(l.path)) continue;
      const cite = formatCitation(l);
      if (hints.has(cite) || (perFile.get(file) ?? 0) >= MAX_HINTS_PER_FILE || hints.size >= MAX_HINTS) continue;
      perFile.set(file, (perFile.get(file) ?? 0) + 1);
      hints.set(cite, `${cite} (${l.label ? `${l.label}, ` : ''}step ${step.seq})`);
    }
  }
  return [...hints.values()];
}
