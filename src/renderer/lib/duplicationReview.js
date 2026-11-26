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
//   - similarity (AD_HOC-001) is each copy's order-sensitive similarity to
//     the group's displayed reference, as main measured it. Labels are floored
//     to one decimal, so a score below a threshold never reads as the
//     threshold; missing evidence reads "Unavailable", never 100%. The
//     minimum-similarity filter runs in main over the full result set; the
//     filter summary reports matching / total groups, what was hidden, and
//     that the stat strip is unfiltered.
import { DUPLICATION_DEFINITIONS, DEFAULT_MIN_SIMILARITY, MIN_MATCHED_TOKENS } from '../../shared/duplication/contract.js';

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

/**
 * "93.3%": a similarity percentage floored to one decimal (never rounded up,
 * so 89.95 reads 89.9%, below a 90% threshold); "Unavailable" without a score.
 */
export function similarityLabel(percent) {
  if (!isNum(percent)) return 'Unavailable';
  const tenths = Math.floor(percent * 10 + 1e-9) / 10;
  return `${Number.isInteger(tenths) ? tenths : tenths.toFixed(1)}%`;
}

/** An instance's similarity cell: "Reference", its floored percentage, or "Unavailable". */
const instanceSimilarity = (s) => (s?.status === 'reference' ? 'Reference' : s?.status === 'available' ? similarityLabel(s.percent) : 'Unavailable');

/** Duplication groups → list rows with linkable instances and their pair options. */
export function duplicationRows(dup) {
  return (dup?.clusters ?? []).map((c) => {
    const k = groupKind(c);
    const ref = c.reference ?? null;
    const isRef = (i) => i.referenceSimilarity?.status === 'reference' || (ref != null && i.role === 'anchor' && i.path === ref.path && i.startLine === ref.startLine);
    const excluded = isNum(c.excludedInstanceCount) && c.excludedInstanceCount > 0 ? c.excludedInstanceCount : 0;
    // The reference first, then the copies in the query's order.
    const ordered = [...(c.instances ?? [])].sort((x, y) => Number(isRef(y)) - Number(isRef(x)));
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
      similarity: similarityLabel(c.minReferenceSimilarity),
      referenceName: ref ? `${fileName(ref.path)}:${ref.startLine}–${ref.endLine}` : null,
      excluded: excluded
        ? `${plural(excluded, 'location')} below the threshold or without evidence ${excluded === 1 ? 'is' : 'are'} hidden.`
        : null,
      instances: ordered.map((i, n) => ({
        key: `${i.path}:${i.startLine}:${n}`,
        path: i.path,
        startLine: i.startLine,
        endLine: i.endLine,
        name: `${fileName(i.path)}:${i.startLine}–${i.endLine}`,
        dir: dirName(i.path),
        span: lineSpanLabel(i.startLine, i.endLine),
        source: i.source ?? null,
        isReference: isRef(i),
        similarity: i.referenceSimilarity ? instanceSimilarity(i.referenceSimilarity) : null,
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

/** "90%" / "89.9%": a threshold as set (tenths). */
const thresholdLabel = (v) => `${Number.isInteger(v) ? v : Number(v).toFixed(1)}%`;

/**
 * The minimum-similarity filter as the list explains it (AD_HOC-001):
 * { active, counts, hidden, metricsNote, empty }. counts is "N matching of M
 * groups at ≥ X% similarity" (or "M groups · no similarity filter"); hidden
 * what the filter left out; metricsNote that the stat strip is unfiltered;
 * empty the empty-state text when nothing is listed (null otherwise). Null
 * without a DTO, an unavailable analysis or a DTO without a filter.
 */
export function duplicationFilterSummary(dup) {
  const f = dup?.filter;
  if (!dup || dup.available !== true || !f) return null;
  const total = isNum(f.totalGroups) ? f.totalGroups : 0;
  const matching = isNum(f.matchingGroups) ? f.matchingGroups : 0;
  const minTokens = isNum(f.minMatchedTokens) ? f.minMatchedTokens : MIN_MATCHED_TOKENS;
  const metricsNote = 'The stat strip (duplicated lines and clone groups) is repository-wide and unfiltered; the minimum similarity applies to this list only.';
  const none = (dup.clusters ?? []).length === 0;
  if (f.active !== true || !isNum(f.minSimilarity)) {
    return { active: false, counts: `${plural(total, 'group')} · no similarity filter`, hidden: null, metricsNote, empty: none ? 'No duplicated code found for this commit.' : null };
  }
  const at = thresholdLabel(f.minSimilarity);
  const x = f.excluded ?? {};
  const parts = [];
  if (x.belowThreshold > 0) parts.push(`${num(x.belowThreshold)} below ${at}`);
  if (x.unavailable > 0) parts.push(`${num(x.unavailable)} with unavailable evidence`);
  if (x.belowMinTokens > 0) parts.push(`${num(x.belowMinTokens)} under ${num(minTokens)} matched tokens`);
  return {
    active: true,
    counts: `${num(matching)} matching of ${plural(total, 'group')} at ≥ ${at} similarity`,
    hidden: parts.length ? `Hidden: ${parts.join(' · ')}` : null,
    metricsNote,
    empty: none
      ? `No group has every shown copy at least ${at} similar to its reference (of ${plural(total, 'verified group')}). Groups also need at least ${num(minTokens)} matched tokens. Lower the minimum similarity to inspect more findings.`
      : null,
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
    { k: 'Similarity', text: d.referenceSimilarity ?? DUPLICATION_DEFINITIONS.referenceSimilarity },
    { k: 'Minimum similarity', text: `${thresholdLabel(d.minimumSimilarity ?? DEFAULT_MIN_SIMILARITY)} by default. ${d.minimumSimilarityRule ?? DUPLICATION_DEFINITIONS.minimumSimilarityRule}` },
    { k: 'No overlap score', text: d.similarity },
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

/** Why a pair's similarity is unavailable. */
const SIMILARITY_REASONS = Object.freeze({
  incompatible_evidence: 'The stored tokens of this pair do not agree with the stored match type (for example reordered or changed tokens), so no similarity is claimed.',
  missing_source: 'The stored source of one side is missing for the analysed revision, so no similarity is claimed.',
  missing_tokens: 'The stored tokens of this pair are missing, so no similarity is claimed.',
  no_reference_evidence: 'This copy has no stored evidence against the reference, so no similarity is claimed.',
});

/** A pair's similarity as the comparison explains it: { label, text, percent }, or null without a score in the DTO. */
function comparisonSimilarity(s) {
  if (!s) return null;
  if (s.status !== 'available' || !isNum(s.percent)) {
    return { label: 'Similarity unavailable', text: SIMILARITY_REASONS[s.reason] ?? 'No similarity is claimed for this pair.', percent: null };
  }
  const ids = s.changed?.identifier ?? 0;
  const lits = s.changed?.literal ?? 0;
  return {
    label: `${similarityLabel(s.percent)} similar`,
    text: `${num(s.identical)} of ${num(s.compared)} aligned tokens are identical; ${num(s.compared - s.identical)} differ (${plural(ids, 'identifier')}, ${plural(lits, 'literal')}).`,
    percent: s.percent,
  };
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
      label: role === 'anchor' ? 'Reference' : 'Instance',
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
    similarity: comparisonSimilarity(evidence.referenceSimilarity),
    sides: [side('anchor'), side('member')],
    identifierChanges: listed(evidence.identifierChanges, (c) => `${c.from} → ${c.to}`),
    literalChanges: listed(evidence.literalChanges, (c) => `${c.before} → ${c.after}`),
    tokens: { status: tokens.status, note: tokenNote },
  };
}
