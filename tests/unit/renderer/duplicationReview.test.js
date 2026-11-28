// Duplication review view-model (DUPACC-007): match-kind labels without
// severity, the honest list summary (returned / total, caps, completeness
// counters and reasons), the detector explanations, the stored-pair selector
// and the side-by-side comparison built from verified pair evidence (matched
// region, changed identifiers and literals), with every bound reported.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateHelp } from '../../../src/shared/help/helpContent.js';
import { getMetric } from '../../../src/shared/help/glossary.js';
import {
  MATCH_KIND_LABELS,
  matchKindLabel,
  matchKindTone,
  duplicationSummary,
  duplicationExplanations,
  pairOptions,
  comparisonView,
  sideLines,
  evidenceKey,
  MAX_COMPARE_LINES,
} from '../../../src/renderer/lib/duplicationReview.js';
import { cloneRows, qualityStatCells } from '../../../src/renderer/lib/qualityModel.js';
import { DUPLICATION_DEFINITIONS } from '../../../src/shared/duplication/contract.js';
import { REASON_TEXT, INCOMPLETE_FALLBACK_TEXT, duplicationIncompleteText, duplicationUnavailableText } from '../../../src/shared/report/duplicationText.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'c0ffee'.padEnd(40, '0');

/** A source text and the offsets of a word in it. */
const at = (text, word, from = 0) => {
  const s = text.indexOf(word, from);
  return { startOffset: s, endOffset: s + word.length };
};

// Anchor: "const total = 1;\nreturn total;\n"   Member: "const sum = 2;\nreturn sum;\n"
const A = 'const total = 1;\nreturn total;';
const M = 'const sum = 2;\nreturn sum;';
const tok = (text, word, kind, from) => ({ text: word, kind, ...at(text, word, from) });
const PAIRS = [
  { index: 0, anchor: tok(A, 'const', 'syntax'), member: tok(M, 'const', 'syntax'), change: 'same' },
  { index: 1, anchor: tok(A, 'total', 'identifier'), member: tok(M, 'sum', 'identifier'), change: 'identifier' },
  { index: 2, anchor: tok(A, '=', 'syntax'), member: tok(M, '=', 'syntax'), change: 'same' },
  { index: 3, anchor: tok(A, '1', 'literal'), member: tok(M, '2', 'literal'), change: 'literal' },
  { index: 4, anchor: tok(A, ';', 'syntax'), member: tok(M, ';', 'syntax'), change: 'same' },
  { index: 5, anchor: tok(A, 'return', 'syntax'), member: tok(M, 'return', 'syntax'), change: 'same' },
  { index: 6, anchor: tok(A, 'total', 'identifier', 20), member: tok(M, 'sum', 'identifier', 16), change: 'identifier' },
];

function side(path, text, blobSha, over = {}) {
  return {
    path, blobSha, startToken: 0, endToken: 7, startOffset: 0, endOffset: text?.length ?? 0, startLine: 10, endLine: 11,
    source: 'available', text, textStartLine: 10, textStartOffset: 0, matchStart: 0, matchEnd: text?.length ?? 0, textTruncated: false,
    ...over,
  };
}

function evidence(over = {}) {
  return {
    commitSha: SHA, clusterId: 3, evidenceId: 2, caps: { maxTokens: 500, maxChars: 20000 },
    available: true, algorithmVersion: 'duplication-v1', reason: null, found: true,
    matchKind: 'changed_literal', kind: 'changed_literal', definition: DUPLICATION_DEFINITIONS.matchKinds.changed_literal,
    sharedTokens: 7,
    anchor: side('src/a/total.js', A, 'a'.repeat(40)),
    member: side('src/b/sum.js', M, 'b'.repeat(40), { startLine: 30, endLine: 31, textStartLine: 30 }),
    identifierChanges: { total: 1, returned: 1, capped: false, items: [{ from: 'total', to: 'sum' }] },
    literalChanges: { total: 1, returned: 1, capped: false, items: [{ anchorToken: 3, memberToken: 3, before: '1', after: '2' }] },
    tokens: { status: 'available', total: 7, returned: 7, capped: false, pairs: PAIRS },
    ...over,
  };
}

const marked = (lines, mark) => lines.flatMap((l) => l.segments.filter((s) => s.mark === mark).map((s) => s.text));

describe('match kinds (AC2, AC4)', () => {
  it('labels the verified kinds and never Near', () => {
    expect(MATCH_KIND_LABELS).toEqual({ exact: 'Exact', structural: 'Structural', changed_literal: 'Changed literals', unavailable: 'Evidence unavailable' });
    expect(matchKindLabel('exact')).toBe('Exact');
    expect(matchKindLabel('near')).toBe('Evidence unavailable');
    expect(matchKindLabel(undefined)).toBe('Evidence unavailable');
    expect(Object.values(MATCH_KIND_LABELS).join(' ')).not.toMatch(/near/i);
  });

  it('uses no severity tones: no red or amber for any match kind', () => {
    for (const k of ['exact', 'structural', 'changed_literal', 'unavailable']) expect(['red', 'yellow']).not.toContain(matchKindTone(k));
  });

  it('builds clone rows from verified kinds, shared tokens and per-instance line spans, with no Dice percentage', () => {
    const rows = cloneRows({
      clusters: [
        { clusterId: 1, kind: 'structural', sharedTokens: 150, tokenCount: 150, duplicatedTokens: 150, lineCount: 25, instanceCount: 2, instances: [
          { path: 'src/a/x.js', role: 'anchor', evidenceId: null, startLine: 10, endLine: 29, lines: 20 },
          { path: 'src/b/y.js', role: 'member', evidenceId: 1, startLine: 40, endLine: 64, lines: 25 },
        ] },
        { clusterId: 2, kind: 'unavailable', verifiedMatchKind: 'exact', sharedTokens: 60, instanceCount: 2, similarity: 100, instances: [] },
      ],
    });
    expect(rows[0]).toMatchObject({ key: 1, clusterId: 1, kindKey: 'structural', kind: 'Structural', sharedTokens: '150', copies: '2' });
    expect(rows[0]).not.toHaveProperty('sim');
    expect(rows[0].instances.map((i) => i.span)).toEqual(['20 lines', '25 lines']);
    expect(rows[0].instances[0]).toMatchObject({ path: 'src/a/x.js', startLine: 10, endLine: 29, name: 'x.js:10–29', dir: 'src/a' });
    expect(rows[0].pairs).toEqual([{ evidenceId: 1, label: 'y.js:40–64', path: 'src/b/y.js' }]);
    // A group whose stored source is missing is never shown as exact, whatever the worker stored.
    expect(rows[1]).toMatchObject({ kindKey: 'unavailable', kind: 'Evidence unavailable' });
    expect(JSON.stringify(rows)).not.toMatch(/Near|100%/);
  });
});

describe('duplicationSummary (AC3)', () => {
  const dup = (over = {}) => ({
    available: true, status: 'complete', incomplete: false, reason: null, candidates: 12, verified: 9, skipped: 0,
    total: 3, returned: 3, capped: false, limit: 500, maxLimit: 5000,
    clusters: [{ kind: 'exact' }, { kind: 'structural' }, { kind: 'unavailable' }],
    ...over,
  });

  it('reports returned / total, the counters and the kinds of the listed groups', () => {
    const s = duplicationSummary(dup());
    expect(s.available).toBe(true);
    expect(s.counts).toBe('3 of 3 groups');
    expect(s.cap).toBeNull();
    expect(s.kinds).toBe('1 exact · 1 structural · 0 changed literals · 1 evidence unavailable');
    expect(s.analysis).toBe('Analysis complete · 12 candidates · 9 verified · 0 skipped');
    expect(s.incomplete).toBeNull();
  });

  it('names the query cap when the list is capped', () => {
    const s = duplicationSummary(dup({ total: 1527, returned: 500, capped: true }));
    expect(s.counts).toBe('500 of 1,527 groups');
    expect(s.cap).toBe('List capped at 500 groups (query maximum 5,000). A capped list does not mean detection stopped.');
  });

  it('explains an incomplete analysis with the shared lower-bound wording and counters (DUPHL-005)', () => {
    const s = duplicationSummary(dup({ status: 'incomplete', incomplete: true, reason: 'candidate_budget', skipped: 4 }));
    expect(s.analysis).toBe('Analysis incomplete · 12 candidates · 9 verified · 4 skipped');
    expect(s.incomplete).toMatchObject({ reason: 'candidate_budget' });
    expect(s.incomplete.text).toBe(duplicationIncompleteText({ reason: 'candidate_budget', candidates: 12, skipped: 4 }));
    expect(s.incomplete.text).toBe(`${REASON_TEXT.candidate_budget} 12 of 16 candidate matches checked.`);
    const g = duplicationSummary(dup({ status: 'incomplete', incomplete: true, reason: 'grouping_budget' }));
    expect(g.incomplete.text).toBe(`${REASON_TEXT.grouping_budget} 12 of 12 candidate matches checked.`);
    const u = duplicationSummary(dup({ status: 'incomplete', incomplete: true, reason: 'unavailable_evidence' }));
    expect(u.incomplete.text).toBe(`${INCOMPLETE_FALLBACK_TEXT} 12 of 12 candidate matches checked.`);
    const other = duplicationSummary(dup({ status: 'incomplete', incomplete: true, reason: 'something_new', candidates: null }));
    expect(other.incomplete.text).toBe(INCOMPLETE_FALLBACK_TEXT);
    // Never a raw reason code.
    for (const t of [s, g, u, other].map((x) => x.incomplete.text)) expect(t).not.toMatch(/candidate_budget|grouping_budget|unavailable_evidence|something_new/);
  });

  it('shows no coverage percentage before a current analysis and "at least N%" for an incomplete one (DUPHL-005)', () => {
    const cell = (duplication) => qualityStatCells({ duplication }).find((c) => c.k === 'Duplicated lines');
    expect(cell({ available: false, incomplete: true, share: 0, duplicatedLines: 0, clusters: 0 })).toMatchObject({ v: '—', sub: 'reanalysis required' });
    const inc = cell({ available: true, incomplete: true, share: 0.05, duplicatedLines: 50, clusters: 2 });
    expect(inc.v).toBe('at least 5.0%');
    expect(inc.sub).toBe('50 lines · 2 clone groups');
    expect(`${inc.v} ${inc.sub}`).not.toMatch(/incomplete/);
    // A complete analysis renders exactly as before.
    expect(cell({ available: true, incomplete: false, share: 0.05, duplicatedLines: 50, clusters: 2 })).toMatchObject({ v: '5.0%', sub: '50 lines · 2 clone groups' });
  });

  it('asks for a reanalysis instead of showing legacy results', () => {
    const s = duplicationSummary({ available: false, reason: 'reanalysis_required', total: 0, returned: 0, clusters: [] });
    expect(s.available).toBe(false);
    expect(s.incomplete).toMatchObject({ reason: 'reanalysis_required' });
    expect(s.incomplete.text).toBe(duplicationUnavailableText({ reason: 'reanalysis_required' }));
    expect(duplicationSummary(null)).toBeNull();
  });
});

describe('duplicationExplanations (AC4)', () => {
  it('explains the threshold, normalization, kinds, size, coverage and test inclusion from the definitions', () => {
    const ex = duplicationExplanations(DUPLICATION_DEFINITIONS);
    const by = Object.fromEntries(ex.map((e) => [e.k, e.text]));
    expect(Object.keys(by)).toEqual(['Threshold', 'Normalization', 'Exact', 'Structural', 'Changed literals', 'Evidence unavailable', 'Size', 'Coverage', 'Tests', 'Similarity', 'Minimum similarity', 'No overlap score']);
    expect(by.Threshold).toContain(String(DUPLICATION_DEFINITIONS.minMatchedTokens));
    expect(by.Normalization).toMatch(/comments/i);
    expect(by.Structural).toBe(DUPLICATION_DEFINITIONS.matchKinds.structural);
    expect(by.Coverage).toContain(DUPLICATION_DEFINITIONS.percentage.numerator);
    expect(by.Coverage).toContain(DUPLICATION_DEFINITIONS.percentage.denominator);
    expect(by.Tests).toMatch(/included/i);
    expect(by['No overlap score']).toBe(DUPLICATION_DEFINITIONS.similarity);
    // No semantic-equivalence or severity claims.
    const all = ex.map((e) => e.text).join(' ');
    expect(all).not.toMatch(/\bsame behaviou?r\b|equivalent code|severity|critical|dangerous/i);
  });

  it('falls back to the shared contract when a DTO carries no definitions', () => {
    expect(duplicationExplanations(undefined)).toEqual(duplicationExplanations(DUPLICATION_DEFINITIONS));
  });
});

describe('pairOptions and evidenceKey (AC1, AC5)', () => {
  it('offers one option per stored member pair and nothing to pair otherwise', () => {
    const cluster = { clusterId: 4, instances: [
      { path: 'a.js', role: 'anchor', evidenceId: null, startLine: 1, endLine: 9 },
      { path: 'b.js', role: 'member', evidenceId: 7, startLine: 3, endLine: 11 },
      { path: 'c.js', role: 'member', evidenceId: 8, startLine: 5, endLine: 12 },
      { path: 'd.js', role: null, evidenceId: null, startLine: 5, endLine: 12 },
    ] };
    expect(pairOptions(cluster).map((o) => o.evidenceId)).toEqual([7, 8]);
    expect(pairOptions({ instances: [] })).toEqual([]);
    expect(pairOptions(null)).toEqual([]);
  });

  it('keys evidence by revision, group and pair', () => {
    expect(evidenceKey('K', 3, 2)).toBe('K|3|2');
    expect(evidenceKey('K', 3, null)).toBe('K|3|first');
  });
});

describe('sideLines (AC2, AC5)', () => {
  it('marks the matched region, changed identifiers and changed literals from the pair tokens', () => {
    const lines = sideLines(evidence().anchor, PAIRS, 'anchor');
    expect(lines.lines.map((l) => l.n)).toEqual([10, 11]);
    expect(lines.lines.map((l) => l.segments.map((s) => s.text).join(''))).toEqual(['const total = 1;', 'return total;']);
    expect(marked(lines.lines, 'identifier')).toEqual(['total', 'total']);
    expect(marked(lines.lines, 'literal')).toEqual(['1']);
    expect(marked(lines.lines, 'match').join('')).toContain('const');
    const member = sideLines(evidence().member, PAIRS, 'member');
    expect(member.lines.map((l) => l.n)).toEqual([30, 31]);
    expect(marked(member.lines, 'identifier')).toEqual(['sum', 'sum']);
    expect(marked(member.lines, 'literal')).toEqual(['2']);
  });

  it('leaves text outside the matched region unmarked', () => {
    const text = 'let pre = 0;\nconst total = 1;';
    const s = side('x.js', text, 'x', { matchStart: 13, matchEnd: text.length, textStartLine: 1, startLine: 2 });
    const { lines } = sideLines(s, [], 'anchor');
    expect(lines[0].segments).toEqual([{ text: 'let pre = 0;', mark: 'none' }]);
    expect(lines[1].segments).toEqual([{ text: 'const total = 1;', mark: 'match' }]);
  });

  it('shifts absolute token offsets by the window start and drops tokens outside the window', () => {
    const text = 'const total = 1;';
    const s = side('x.js', text, 'x', { textStartOffset: 100 });
    const pairs = [
      { index: 0, anchor: { text: 'total', kind: 'identifier', startOffset: 106, endOffset: 111 }, member: {}, change: 'identifier' },
      { index: 1, anchor: { text: 'far', kind: 'identifier', startOffset: 900, endOffset: 903 }, member: {}, change: 'identifier' },
    ];
    expect(marked(sideLines(s, pairs, 'anchor').lines, 'identifier')).toEqual(['total']);
  });

  it('draws at most maxLines lines and counts the rest', () => {
    const text = Array.from({ length: 50 }, (_, i) => `line${i}`).join('\n');
    const s = side('x.js', text, 'x', { matchEnd: text.length, textStartLine: 1 });
    const r = sideLines(s, [], 'anchor', 20);
    expect(r.lines).toHaveLength(20);
    expect(r.hiddenLines).toBe(30);
    expect(MAX_COMPARE_LINES).toBeGreaterThan(0);
    expect(sideLines(s, [], 'anchor').lines.length).toBeLessThanOrEqual(MAX_COMPARE_LINES);
  });

  it('answers no lines for an unavailable side', () => {
    expect(sideLines(side('x.js', null, 'x', { source: 'unavailable', text: null }), PAIRS, 'anchor')).toEqual({ lines: [], hiddenLines: 0 });
  });
});

describe('help and glossary match the detector (AC6)', () => {
  const md = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/quality.md'), 'utf8');

  it('describes verified kinds, shared tokens, line spans, caps, completeness and Compare in quality.md', () => {
    for (const s of ['**Exact**', '**Structural**', '**Changed literals**', '**Evidence unavailable**', '**Shared tokens**', '**Compare**', 'line span', 'working tree', 'incomplete', 'capped', `${DUPLICATION_DEFINITIONS.minMatchedTokens} tokens`, 'Test files are included']) {
      expect(md, s).toContain(s);
    }
    expect(md).not.toMatch(/\*\*Near\*\*|\*\*Sim\*\*|clone similarity|100% is an exact copy/);
    expect(validateHelp('quality', md)).toEqual([]);
  });

  it('retires the Dice clone_similarity entry and defines match kind and shared tokens', () => {
    expect(getMetric('clone_similarity')).toBeFalsy();
    const kind = getMetric('clone_match_kind');
    const shared = getMetric('clone_shared_tokens');
    expect(kind.screens).toContain('quality');
    expect(shared.screens).toContain('quality');
    expect(`${kind.short} ${kind.long}`).not.toMatch(/dice|similarity %/i);
    expect(shared.long).toMatch(/line span/i);
    const dup = getMetric('duplicated_lines');
    expect(dup.long).toMatch(/tests are included/i);
    expect(dup.long).not.toMatch(/6 lines|identifier names and literal values, so renamed/);
  });
});

describe('comparisonView (AC1–AC3)', () => {
  it('shows both stored sides at the analysed revision with spans, shared size and changes', () => {
    const v = comparisonView(evidence());
    expect(v.state).toBe('ready');
    expect(v).toMatchObject({ kind: 'changed_literal', kindLabel: 'Changed literals', revision: SHA.slice(0, 7), commitSha: SHA });
    expect(v.explanation).toBe(DUPLICATION_DEFINITIONS.matchKinds.changed_literal);
    expect(v.sharedLabel).toBe('7 shared tokens');
    expect(v.revisionNote).toMatch(/stored source/i);
    expect(v.revisionNote).toMatch(/working tree/i);
    const [a, m] = v.sides;
    expect(a).toMatchObject({ role: 'anchor', path: 'src/a/total.js', name: 'total.js', blobShort: 'aaaaaaa', span: 'lines 10–11 · 2 lines', available: true });
    expect(m).toMatchObject({ role: 'member', path: 'src/b/sum.js', span: 'lines 30–31 · 2 lines' });
    expect(a.open).toEqual({ path: 'src/a/total.js', startLine: 10, endLine: 11 });
    expect(v.identifierChanges.items).toEqual(['total → sum']);
    expect(v.literalChanges.items).toEqual(['1 → 2']);
    expect(v.identifierChanges.note).toBeNull();
    expect(v.tokens.note).toBeNull();
  });

  it('says when tokens, listed changes or text were capped', () => {
    const e = evidence({
      tokens: { status: 'available', total: 1200, returned: 500, capped: true, pairs: PAIRS },
      identifierChanges: { total: 900, returned: 500, capped: true, items: [{ from: 'a', to: 'b' }] },
      anchor: side('src/a/total.js', A, 'a'.repeat(40), { textTruncated: true }),
    });
    const v = comparisonView(e);
    expect(v.sharedLabel).toBe('7 shared tokens');
    expect(v.tokens.note).toBe('Highlights cover the first 500 of 1,200 matched tokens.');
    expect(v.identifierChanges.note).toBe('500 of 900 listed.');
    expect(v.sides[0].truncated).toBe('Source cut at 20,000 characters.');
    expect(v.sides[1].truncated).toBeNull();
  });

  it('explains unavailable stored source without claiming a match kind', () => {
    const e = evidence({
      kind: 'unavailable', definition: DUPLICATION_DEFINITIONS.matchKinds.unavailable,
      member: side('src/b/sum.js', null, 'b'.repeat(40), { source: 'unavailable', text: null, matchStart: null, matchEnd: null, startLine: 30, endLine: 31 }),
    });
    const v = comparisonView(e);
    expect(v.kindLabel).toBe('Evidence unavailable');
    expect(v.explanation).toBe(DUPLICATION_DEFINITIONS.matchKinds.unavailable);
    expect(v.sides[1]).toMatchObject({ available: false, lines: [] });
    expect(v.sides[1].unavailableText).toMatch(/not stored/i);
    // Jump-to-file stays available for the missing side.
    expect(v.sides[1].open).toEqual({ path: 'src/b/sum.js', startLine: 30, endLine: 31 });
    expect(v.sides[0].available).toBe(true);
  });

  it('explains unavailable token evidence and draws the matched region without token marks', () => {
    const v = comparisonView(evidence({ tokens: { status: 'unavailable', total: 7, returned: 0, capped: false, pairs: [] } }));
    expect(v.tokens.note).toMatch(/token evidence.*not stored/i);
    expect(marked(v.sides[0].lines, 'identifier')).toEqual([]);
    expect(marked(v.sides[0].lines, 'match').length).toBeGreaterThan(0);
  });

  it('answers reanalysis, missing and error states', () => {
    expect(comparisonView({ available: false, reason: 'reanalysis_required', found: false })).toMatchObject({ state: 'reanalysis' });
    expect(comparisonView(evidence({ found: false }))).toMatchObject({ state: 'missing' });
    expect(comparisonView(null)).toMatchObject({ state: 'error' });
  });

  it('marks an exact pair with no changed tokens', () => {
    const same = PAIRS.map((p) => ({ ...p, member: p.anchor, change: 'same' }));
    const v = comparisonView(evidence({
      kind: 'exact', matchKind: 'exact', definition: DUPLICATION_DEFINITIONS.matchKinds.exact,
      member: side('src/b/copy.js', A, 'c'.repeat(40)),
      identifierChanges: { total: 0, returned: 0, capped: false, items: [] },
      literalChanges: { total: 0, returned: 0, capped: false, items: [] },
      tokens: { status: 'available', total: 7, returned: 7, capped: false, pairs: same },
    }));
    expect(v.kindLabel).toBe('Exact');
    for (const s of v.sides) {
      expect(marked(s.lines, 'identifier')).toEqual([]);
      expect(marked(s.lines, 'literal')).toEqual([]);
    }
  });
});
