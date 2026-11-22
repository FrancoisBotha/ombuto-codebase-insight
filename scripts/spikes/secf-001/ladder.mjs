// SECF-001 spike: the evidence ladder as far as the spike can take it
// (epic 29 §3 Transform). The real ladder lands in epic 29 ticket 5; it works
// on the enclosing function's reach, where the spike uses file-level reach
// (metric_flow_file.reach_prod, epic 27):
//   source, or a non-literal / interpolated argument in a file production
//   entry points reach (when the rule lets reach promote)  → high
//   nonliteral / interpolated                               → medium
//   literal, or pattern only                                → the rule's baseConfidence
//   a sanitiser on the path                                 → one step lower
import os from 'node:os';
import path from 'node:path';

const STEPS = ['low', 'medium', 'high'];

/** metric_entry_point kinds that take outside requests; only their reach promotes a finding. */
export const REQUEST_ENTRY_KINDS = Object.freeze(['http_route', 'message', 'ipc']);
const PROMOTABLE = new Set(['nonliteral', 'interpolated', 'source']);

/**
 * @param {{argKind: string|null, sanitised: boolean}} match
 * @param {{baseConfidence?: 'low'|'medium'}} rule
 * @returns {'low'|'medium'|'high'}
 */
export function confidenceFor(match, rule) {
  let level;
  if (match.argKind === 'source') level = 'high';
  else if (match.argKind === 'nonliteral' || match.argKind === 'interpolated') level = 'medium';
  else level = rule.baseConfidence ?? 'low';
  if (match.sanitised) level = STEPS[Math.max(0, STEPS.indexOf(level) - 1)];
  return level;
}

/**
 * Confidence once file-level reach is known: reach counts like a
 * same-function source for a non-literal argument, unless the rule sets
 * `reachPromotes: false`.
 */
export function confidenceWithReach(match, rule, reach) {
  if (reach > 0 && PROMOTABLE.has(match.argKind) && rule.reachPromotes !== false) {
    return confidenceFor({ argKind: 'source', sanitised: match.sanitised }, rule);
  }
  return confidenceFor(match, rule);
}

/** Adds `reach` and `confidenceWithReach` to each finding; returns the counts by confidence. */
export function applyReach(findings, reach, rulesById = new Map()) {
  const counts = { high: 0, medium: 0, low: 0 };
  for (const f of findings) {
    f.reach = (reach instanceof Map ? reach.get(f.path) : reach[f.path]) ?? 0;
    f.confidenceWithReach = confidenceWithReach(f, rulesById.get(f.ruleId) ?? { baseConfidence: f.confidence }, f.reach);
    counts[f.confidenceWithReach]++;
  }
  return counts;
}

/** Where reach.mjs keeps a repository's per-file reach and stage times. */
export function reachFileFor(repoPath) {
  return path.join(os.tmpdir(), `secf-001-${path.basename(path.resolve(repoPath))}.reach.json`);
}
