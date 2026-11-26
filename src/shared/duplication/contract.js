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
