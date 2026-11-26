import { isGeneratedPath } from '../files/fileHeuristics.js';

export const DUPLICATION_VERSION = 'duplication-v1';
export const MIN_MATCHED_TOKENS = 50;
export const LANGUAGES = Object.freeze(['javascript', 'typescript', 'tsx', 'python', 'java', 'csharp', 'go', 'rust', 'ruby']);

// Tests participate. Exclusions are resolved by the caller before extraction.
export function eligibleFile({ path, language, parseStatus, isGenerated = false, excluded = false }) {
  return !excluded && !isGenerated && !isGeneratedPath(path) && parseStatus === 'parsed' && LANGUAGES.includes(language);
}

export function compatibleLanguages(a, b) {
  return LANGUAGES.includes(a) && a === b;
}

/**
 * Compare ordered source tokens AFTER grammar-aware removal of comments and
 * insignificant whitespace. Preserve syntax (including interpolation), literal
 * spelling and identifiers. This classifies evidence, not semantic equivalence.
 * Identifier maps are bijective over the entire common region.
 * @param {{kind: string, text: string}[]|null} a
 * @param {{kind: string, text: string}[]|null} b
 */
export function classifyTokens(a, b) {
  const valid = (tokens) => Array.isArray(tokens) && tokens.length > 0 && tokens.every(token =>
    token != null && ['identifier', 'literal', 'syntax'].includes(token.kind) &&
    typeof token.text === 'string' && token.text.length > 0);
  if (!valid(a) || !valid(b)) return 'unavailable';
  if (a.length !== b.length) return 'different';
  const forward = new Map(); const reverse = new Map();
  let renamed = false; let literals = false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]; const y = b[i];
    if (x.kind !== y.kind) return 'different';
    if (x.kind === 'identifier') {
      if ((forward.has(x.text) && forward.get(x.text) !== y.text) || (reverse.has(y.text) && reverse.get(y.text) !== x.text)) return 'different';
      forward.set(x.text, y.text); reverse.set(y.text, x.text);
      renamed ||= x.text !== y.text;
    } else if (x.text !== y.text) {
      if (x.kind !== 'literal') return 'different';
      literals = true;
    }
  }
  return literals ? 'changed_literal' : renamed ? 'structural' : 'exact';
}

/** Verified match kinds from the strongest to the weakest claim; a group takes its weakest member's. */
export const MATCH_KIND_ORDER = Object.freeze(['exact', 'structural', 'changed_literal']);

/**
 * A group's match kind from its stored member evidence (DUPACC-005, shared
 * with the report providers by DUPACC-006): `verifiedMatchKind` is the
 * weakest stored kind (null without evidence or with an instance no evidence
 * row covers); `kind` equals it only when every instance's stored source is
 * present, otherwise it is 'unavailable'. Never exact by default.
 * @param {string[]} evidenceKinds  match_kind of every evidence row of the group
 * @param {{unmatched?: number, missingSourceCount?: number}} counts
 * @returns {{verifiedMatchKind: string|null, evidenceStatus: 'available'|'unavailable', kind: string}}
 */
export function groupMatchKind(evidenceKinds, { unmatched = 0, missingSourceCount = 0 } = {}) {
  const kinds = Array.isArray(evidenceKinds) ? evidenceKinds : [];
  const verifiedMatchKind = kinds.length && !unmatched && kinds.every((k) => MATCH_KIND_ORDER.includes(k))
    ? kinds.reduce((w, k) => (MATCH_KIND_ORDER.indexOf(k) > MATCH_KIND_ORDER.indexOf(w) ? k : w), MATCH_KIND_ORDER[0])
    : null;
  const evidenceStatus = verifiedMatchKind && missingSourceCount === 0 ? 'available' : 'unavailable';
  return { verifiedMatchKind, evidenceStatus, kind: evidenceStatus === 'available' ? verifiedMatchKind : 'unavailable' };
}

/**
 * What the duplication numbers mean (DUPACC-005), carried in the query DTOs
 * so the UI, help, reports and AI context describe the detector the same way.
 */
export const DUPLICATION_DEFINITIONS = Object.freeze({
  algorithmVersion: DUPLICATION_VERSION,
  minMatchedTokens: MIN_MATCHED_TOKENS,
  languages: LANGUAGES,
  includesTests: true,
  eligibility: 'Files in a supported language that parsed, are not generated or vendored and are not excluded from analysis. Test files are included.',
  matchKinds: Object.freeze({
    exact: 'Equal ordered source tokens: identifiers, operators and literal values match; comments and insignificant whitespace are ignored.',
    structural: 'The same ordered token structure with one consistent identifier renaming across the whole region; literal values match. Not a claim of semantic equivalence.',
    changed_literal: 'The same ordered token structure (identifiers may be consistently renamed) with at least one changed literal value.',
    unavailable: 'The stored source or token evidence for an instance is missing, so the match cannot be shown; never treated as exact.',
  }),
  size: 'sharedTokens: the number of tokens in the region common to every instance. Physical line spans are display information and do not qualify a match.',
  ranking: 'By verified duplicated size, duplicatedTokens = shared tokens × (instances − 1), descending; ties by shared tokens, then instance count, then group id.',
  percentage: Object.freeze({
    numerator: 'Lines from the first to the last matched token of every verified instance, counted once per path however many groups cover them.',
    denominator: 'Physical lines of every eligible file (the eligibility policy detection uses). A blob shared by several paths counts once per path.',
    includesTests: true,
  }),
  similarity: 'No token-overlap percentage is reported; match kinds come only from verified ordered-token evidence.',
});

/** Query DTO: result caps do not imply a detector budget was exhausted. */
export function queryEnvelope(analysis, total, clusters) {
  const available = analysis?.algorithm_version === DUPLICATION_VERSION && ['complete', 'incomplete'].includes(analysis.status);
  return { algorithmVersion: available ? DUPLICATION_VERSION : null, available,
    reason: available ? analysis.reason ?? null : 'reanalysis_required',
    incomplete: !available || analysis.status !== 'complete',
    candidates: available ? analysis.candidate_count : null,
    verified: available ? analysis.verified_count : null,
    skipped: available ? analysis.skipped_count : null,
    total: available ? total : 0, returned: available ? clusters.length : 0,
    capped: available && clusters.length < total, clusters: available ? clusters : [] };
}
