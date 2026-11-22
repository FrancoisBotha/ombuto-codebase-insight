// Per-repo security suppression rules (SECF-008, epic 29 §3 Suppression,
// FR-177): a rule id and an optional path glob. A rule with no path suppresses
// that rule's findings in every file; with a path, only in files the glob
// matches. The glob is an exclusion pattern (src/shared/files/pathExclusions.js):
// `folder/` covers the folder, a pattern with `/` is anchored at the repo
// root, `*` stays within a segment, `**` crosses segments, `?` is one
// character, and a bare name (`*.test.js`) matches the file name at any depth.
//
// Pure module: shared by main (the suppressions store), the worker (Transform
// applies the rules to metric_security_finding) and the renderer (inline
// validation in Repository Settings → Suppressions).
import { createPathMatcher, normalisePattern } from '../files/pathExclusions.js';

/** The most rules one repo may store. */
export const MAX_SUPPRESSION_RULES = 500;

/** Rule ids as `insight-ignore:` comments accept them. */
const RULE_ID = /^[A-Za-z0-9_-]+$/;

/**
 * Normalises one rule.
 *
 * @param {unknown} input  `{ ruleId, path? }`
 * @returns {{ok: true, value: {ruleId: string, path: string|null}} | {ok: false, message: string}}
 */
export function normaliseSuppressionRule(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, message: 'A suppression rule needs a rule id.' };
  }
  if (typeof input.ruleId !== 'string' || input.ruleId.trim() === '') {
    return { ok: false, message: 'Enter a rule id, for example js-child-process-exec.' };
  }
  const ruleId = input.ruleId.trim();
  if (!RULE_ID.test(ruleId)) {
    return { ok: false, message: `"${ruleId}" is not a rule id. Rule ids use letters, digits, "-" and "_".` };
  }
  const raw = input.path;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: true, value: { ruleId, path: null } };
  }
  if (typeof raw !== 'string') return { ok: false, message: 'The path glob must be text.' };
  const glob = normalisePattern(raw);
  if (!glob.ok) return { ok: false, message: glob.message };
  return { ok: true, value: { ruleId, path: glob.pattern } };
}

const keyOf = (rule) => `${rule.ruleId}\u0000${rule.path ?? ''}`;

/**
 * Normalises a list: invalid rules are dropped, duplicates removed, and the
 * first-seen order kept.
 *
 * @param {unknown} list
 * @returns {Array<{ruleId: string, path: string|null}>}
 */
export function normaliseSuppressionRules(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const r = normaliseSuppressionRule(item);
    if (!r.ok) continue;
    const key = keyOf(r.value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r.value);
  }
  return out;
}

/** True when two rules are the same once normalised (false when either is invalid). */
export function sameSuppressionRule(a, b) {
  const x = normaliseSuppressionRule(a);
  const y = normaliseSuppressionRule(b);
  return x.ok && y.ok && keyOf(x.value) === keyOf(y.value);
}

/**
 * Builds a matcher over a list of rules. Invalid rules are ignored.
 *
 * @param {unknown} rules
 * @returns {(ruleId: string, repoRelativePath: string) => boolean}  true when a rule suppresses the finding
 */
export function createSuppressionMatcher(rules) {
  const byRule = new Map(); // ruleId -> true (every file) | string[] (globs)
  for (const r of normaliseSuppressionRules(rules)) {
    const current = byRule.get(r.ruleId);
    if (current === true) continue;
    if (r.path === null) byRule.set(r.ruleId, true);
    else byRule.set(r.ruleId, [...(current ?? []), r.path]);
  }
  if (byRule.size === 0) return () => false;
  const matchers = new Map();
  for (const [ruleId, globs] of byRule) matchers.set(ruleId, globs === true ? () => true : createPathMatcher(globs));
  return (ruleId, repoRelativePath) => {
    const m = matchers.get(ruleId);
    return m ? m(String(repoRelativePath ?? '')) : false;
  };
}
