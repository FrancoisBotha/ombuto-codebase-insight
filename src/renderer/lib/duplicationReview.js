// Duplication review view-model (DUPACC-007, epic 38): pure functions behind
// the Code Quality Duplication tab and its side-by-side comparison. No DOM,
// no IPC, no Vue (tests/unit/renderer/duplicationReview.test.js).
//
// Everything shown comes from the verified query DTOs of
// src/main/queries/duplicationQueries.js:
//   - match kinds are the stored verified kinds (exact / structural /
//     changed_literal) or `unavailable` when stored source is missing. No
//     token-overlap (Dice) percentage and no "Near" label exist. Tones carry
//     no severity: a match kind says how two regions match, not how bad it is.
//   - the list summary reports returned / total, the query cap and the
//     analysis counters and reason as stored, so a capped list or an
//     incomplete analysis is never presented as the whole answer.
//   - a comparison is one stored anchor/member pair (getDuplicationEvidence),
//     drawn from the stored blobs of the analysed revision. The matched
//     region and the changed identifier / literal tokens are marked from the
//     pair's verified tokens; nothing is re-tokenized or re-compared here.
//   - rendering is bounded: the query caps tokens and characters, and each
//     side draws at most MAX_COMPARE_LINES lines.
import { DUPLICATION_DEFINITIONS } from '../../shared/duplication/contract.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (isNum(v) ? v.toLocaleString('en-US') : '—');
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const fileName = (p) => String(p ?? '').split('/').pop();
const dirName = (p) => String(p ?? '').split('/').slice(0, -1).join('/');
const short = (sha) => (typeof sha === 'string' && sha ? sha.slice(0, 7) : '—');

/** Lines one comparison side draws at most. */
export const MAX_COMPARE_LINES = 300;

/** Display labels of the verified match kinds. */
export const MATCH_KIND_LABELS = Object.freeze({
  exact: 'Exact',
  structural: 'Structural',
  changed_literal: 'Changed literals',
  unavailable: 'Evidence unavailable',
});

/** Badge tones: informational only, never red / amber. */
const MATCH_KIND_TONES = Object.freeze({ exact: 'blue', structural: 'blue', changed_literal: 'blue', unavailable: 'neutral' });

const kindKey = (kind) => (kind in MATCH_KIND_LABELS ? kind : 'unavailable');

/** "Exact", "Structural", "Changed literals"; anything else is "Evidence unavailable". */
export const matchKindLabel = (kind) => MATCH_KIND_LABELS[kindKey(kind)];

/** The badge tone of a match kind. */
export const matchKindTone = (kind) => MATCH_KIND_TONES[kindKey(kind)];

/** What a stored incomplete-analysis reason means. */
const REASONS = Object.freeze({
  candidate_budget: 'The candidate budget was reached: some candidate regions were not verified, so groups may be missing.',
  grouping_budget: 'The grouping budget was reached: some verified pairs were not grouped, so groups may be missing.',
  unavailable_evidence: 'Stored token evidence was missing for some candidates, so they could not be verified.',
  reanalysis_required: 'These results were not produced by the current duplication detector (or none are stored). Run the analysis again to see verified groups.',
});

const reasonText = (reason) =>
  REASONS[reason] ?? (reason ? `The analysis stopped early (${reason}); some groups may be missing.` : 'The analysis did not finish; some groups may be missing.');

/** `kind` of a group as the list shows it: the query's kind, unavailable without stored source. */
const groupKind = (c) => kindKey(c?.kind);

/** The stored member pairs of a group, one selector option each: { evidenceId, label, path }. */
export function pairOptions(cluster) {
  return (cluster?.instances ?? [])
    .filter((i) => i.role === 'member' && Number.isInteger(i.evidenceId))
    .map((i) => ({ evidenceId: i.evidenceId, label: `${fileName(i.path)}:${i.startLine}–${i.endLine}`, path: i.path }));
}

/** Cache key of one pair's evidence: revision key, group and pair (`first` for the group's default). */
export const evidenceKey = (revisionKey, clusterId, evidenceId) => `${revisionKey}|${clusterId}|${evidenceId ?? 'first'}`;

/** "20 lines": an instance's physical line span, shown apart from the shared token size. */
export const lineSpanLabel = (startLine, endLine) =>
  isNum(startLine) && isNum(endLine) && endLine >= startLine ? plural(endLine - startLine + 1, 'line') : '—';

/** Duplication groups → list rows with linkable instances and their pair options. */
export function duplicationRows(dup) {
  return (dup?.clusters ?? []).map((c) => {
    const k = groupKind(c);
    return {
      key: c.clusterId,
      clusterId: c.clusterId,
      kindKey: k,
      kind: matchKindLabel(k),
      tone: matchKindTone(k),
      sharedTokens: num(c.sharedTokens ?? c.tokenCount),
      duplicatedTokens: num(c.duplicatedTokens),
      copies: num(c.instanceCount),
      pairs: pairOptions(c),
      instances: (c.instances ?? []).map((i, n) => ({
        key: `${i.path}:${i.startLine}:${n}`,
        path: i.path,
        startLine: i.startLine,
        endLine: i.endLine,
        name: `${fileName(i.path)}:${i.startLine}–${i.endLine}`,
        dir: dirName(i.path),
        span: lineSpanLabel(i.startLine, i.endLine),
        source: i.source ?? null,
      })),
    };
  });
}

/**
 * The list summary: { available, counts, cap, kinds, analysis, incomplete }.
 * counts is "returned of total groups"; cap names the query limit when the
 * list was capped; analysis the stored status and counters; incomplete the
 * reason (and its explanation) when the analysis is incomplete or needs a
 * reanalysis, else null. Null without a DTO.
 */
export function duplicationSummary(dup) {
  if (!dup) return null;
  if (dup.available !== true) {
    const reason = dup.reason ?? 'reanalysis_required';
    return { available: false, counts: '', cap: null, kinds: '', analysis: '', incomplete: { reason, text: reasonText(reason) } };
  }
  const listed = dup.clusters ?? [];
  const by = { exact: 0, structural: 0, changed_literal: 0, unavailable: 0 };
  for (const c of listed) by[groupKind(c)]++;
  const total = isNum(dup.total) ? dup.total : listed.length;
  const returned = isNum(dup.returned) ? dup.returned : listed.length;
  const incomplete = dup.incomplete === true || (dup.status != null && dup.status !== 'complete');
  return {
    available: true,
    counts: `${num(returned)} of ${num(total)} groups`,
    cap: dup.capped
      ? `List capped at ${num(dup.limit ?? returned)} groups${isNum(dup.maxLimit) ? ` (query maximum ${num(dup.maxLimit)})` : ''}. A capped list does not mean detection stopped.`
      : null,
    kinds: `${num(by.exact)} exact · ${num(by.structural)} structural · ${num(by.changed_literal)} changed literals · ${num(by.unavailable)} evidence unavailable`,
    analysis: `Analysis ${incomplete ? 'incomplete' : 'complete'} · ${plural(dup.candidates, 'candidate')} · ${num(dup.verified)} verified · ${num(dup.skipped)} skipped`,
    incomplete: incomplete ? { reason: dup.reason ?? null, text: reasonText(dup.reason) } : null,
  };
}

/**
 * How the detector and the numbers are defined, from the DTO's definitions
 * (the shared contract when absent): [{ k, text }].
 */
export function duplicationExplanations(definitions) {
  const d = definitions ?? DUPLICATION_DEFINITIONS;
  const p = d.percentage ?? DUPLICATION_DEFINITIONS.percentage;
  const m = d.matchKinds ?? DUPLICATION_DEFINITIONS.matchKinds;
  const tests = (d.includesTests ?? p.includesTests) !== false;
  return [
    { k: 'Threshold', text: `A group needs a region of at least ${num(d.minMatchedTokens)} tokens common to every instance. Shorter repeats are not reported.` },
    { k: 'Normalization', text: 'Comments and insignificant whitespace are ignored. Identifiers, operators, keywords and literal values are compared in their source order.' },
    { k: 'Exact', text: m.exact },
    { k: 'Structural', text: m.structural },
    { k: 'Changed literals', text: m.changed_literal },
    { k: 'Evidence unavailable', text: m.unavailable },
    { k: 'Size', text: d.size },
    { k: 'Coverage', text: `Duplicated lines % = ${p.numerator} ÷ ${p.denominator}` },
    { k: 'Tests', text: tests ? 'Test files are included in matching and in the coverage percentage.' : 'Test files are not included.' },
    { k: 'No similarity score', text: d.similarity },
  ];
}

// --- the comparison ---------------------------------------------------------------

const MARK_CODES = ['none', 'match', 'identifier', 'literal', 'changed'];
const CHANGE_CODE = { identifier: 2, literal: 3, different: 4 };

/**
 * One side's source window as numbered lines of marked segments:
 * { lines: [{ n, segments: [{ text, mark }] }], hiddenLines }. `mark` is
 * none (outside the matched region), match, identifier, literal or changed
 * (a token the stored pair records as changed). Token offsets are absolute
 * in the blob and shifted by the window start; tokens outside the window are
 * dropped. At most maxLines lines are drawn; hiddenLines counts the rest.
 */
export function sideLines(side, pairs, role, maxLines = MAX_COMPARE_LINES) {
  const text = side?.source === 'available' && typeof side.text === 'string' ? side.text : null;
  if (text === null) return { lines: [], hiddenLines: 0 };
  const codes = new Uint8Array(text.length);
  const clip = (v) => Math.max(0, Math.min(text.length, v));
  if (isNum(side.matchStart) && isNum(side.matchEnd)) codes.fill(1, clip(side.matchStart), clip(side.matchEnd));
  const base = isNum(side.textStartOffset) ? side.textStartOffset : 0;
  for (const p of pairs ?? []) {
    const code = CHANGE_CODE[p?.change];
    const t = p?.[role];
    if (!code || !t || !isNum(t.startOffset) || !isNum(t.endOffset)) continue;
    const s = clip(t.startOffset - base);
    const e = clip(t.endOffset - base);
    if (e > s) codes.fill(code, s, e);
  }
  const first = isNum(side.textStartLine) ? side.textStartLine : 1;
  const lines = [];
  let total = 0;
  let start = 0;
  while (start <= text.length) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    if (lines.length < maxLines) {
      let stop = end;
      if (stop > start && text[stop - 1] === '\r') stop--;
      const segments = [];
      let i = start;
      while (i < stop) {
        const c = codes[i];
        let j = i + 1;
        while (j < stop && codes[j] === c) j++;
        segments.push({ text: text.slice(i, j), mark: MARK_CODES[c] });
        i = j;
      }
      lines.push({ n: first + total, segments });
    }
    total++;
    if (nl === -1) break;
    start = nl + 1;
  }
  return { lines, hiddenLines: total - lines.length };
}

const listed = (list, format) => {
  const items = (list?.items ?? []).map(format);
  const note = list?.capped ? `${num(list.returned ?? items.length)} of ${num(list.total)} listed.` : null;
  return { items, total: list?.total ?? items.length, note };
};

/**
 * One stored pair as the comparison draws it. state is ready, reanalysis
 * (no current analysis), missing (no such pair) or error (no answer). A
 * ready view has the kind (label and definition), the analysed revision, the
 * shared token size, both sides (path, blob, line span, marked lines or why
 * they are unavailable, truncation, the Files target), the listed identifier
 * and literal changes and a note on the token evidence (unavailable or
 * capped).
 */
export function comparisonView(evidence, { maxLines = MAX_COMPARE_LINES } = {}) {
  if (!evidence) return { state: 'error', message: 'Couldn’t load this pair.' };
  if (evidence.available !== true) {
    return { state: 'reanalysis', message: reasonText(evidence.reason ?? 'reanalysis_required') };
  }
  if (!evidence.found) return { state: 'missing', message: 'This pair is not in the stored analysis of this revision.' };
  const kind = kindKey(evidence.kind);
  const tokens = evidence.tokens ?? { status: 'unavailable', pairs: [] };
  const pairs = tokens.status === 'available' ? tokens.pairs ?? [] : [];
  const maxChars = evidence.caps?.maxChars;
  const side = (role) => {
    const s = evidence[role] ?? {};
    const available = s.source === 'available' && typeof s.text === 'string';
    const drawn = sideLines(s, pairs, role, maxLines);
    return {
      role,
      label: role === 'anchor' ? 'Anchor' : 'Member',
      path: s.path,
      name: fileName(s.path),
      dir: dirName(s.path),
      blobSha: s.blobSha ?? null,
      blobShort: short(s.blobSha),
      startLine: s.startLine ?? null,
      endLine: s.endLine ?? null,
      span: isNum(s.startLine) && isNum(s.endLine) ? `lines ${s.startLine}–${s.endLine} · ${lineSpanLabel(s.startLine, s.endLine)}` : 'line span unknown',
      available,
      unavailableText: available ? null : 'The source of this instance is not stored for the analysed revision, so it cannot be shown or highlighted.',
      lines: drawn.lines,
      hiddenLines: drawn.hiddenLines,
      hiddenNote: drawn.hiddenLines > 0 ? `${plural(drawn.hiddenLines, 'more line')} not drawn.` : null,
      truncated: available && s.textTruncated ? `Source cut at ${num(maxChars)} characters.` : null,
      open: { path: s.path, startLine: s.startLine, endLine: s.endLine },
    };
  };
  let tokenNote = null;
  if (tokens.status !== 'available') tokenNote = 'The token evidence of this pair is not stored, so changed identifiers and literals cannot be highlighted.';
  else if (tokens.capped) tokenNote = `Highlights cover the first ${num(tokens.returned)} of ${num(tokens.total)} matched tokens.`;
  return {
    state: 'ready',
    clusterId: evidence.clusterId,
    evidenceId: evidence.evidenceId,
    kind,
    kindLabel: matchKindLabel(kind),
    tone: matchKindTone(kind),
    explanation: evidence.definition ?? DUPLICATION_DEFINITIONS.matchKinds[kind],
    commitSha: evidence.commitSha,
    revision: short(evidence.commitSha),
    revisionNote: `Stored source of the analysed revision ${short(evidence.commitSha)}; working tree edits do not change it.`,
    sharedTokens: evidence.sharedTokens,
    sharedLabel: `${num(evidence.sharedTokens)} shared tokens`,
    sides: [side('anchor'), side('member')],
    identifierChanges: listed(evidence.identifierChanges, (c) => `${c.from} → ${c.to}`),
    literalChanges: listed(evidence.literalChanges, (c) => `${c.before} → ${c.after}`),
    tokens: { status: tokens.status, note: tokenNote },
  };
}
