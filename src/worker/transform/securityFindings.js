// Security findings of a commit: the evidence ladder (SECF-007, epic 29 §3
// Transform, FR-175, FR-177). Pure: confidenceFor, findingReach and
// computeSecurityFindings work on plain rows; loadSecurityFindings reads them
// from insight.db for Transform.
//
// The ladder, per raw_security_match of a commit file, from its rule
// (src/shared/security/rules/) and evidence:
//   pattern only (arg_kind NULL)      the rule's baseConfidence (low unless
//                                     the rule says medium); evidence pattern
//   literal argument                  dropped, unless the rule's argument
//                                     predicate lists `literal` (weak-hash
//                                     rules fire on the algorithm name); then
//                                     baseConfidence; evidence literal
//   non-literal or interpolated       medium; evidence nonliteral | interpolated
//   request source in the function    high; evidence source
//   reached from a production entry   a non-literal or interpolated argument
//   point (below)                     goes to high, unless the rule sets
//                                     reachPromotes false; evidence reach
//                                     (recorded whenever the finding is
//                                     reached, promoting or not, for the same
//                                     argument kinds)
//   a sanitiser on the path           one step lower (never below low);
//                                     evidence sanitiser
// Reach never raises a literal or pattern-only match: being reachable says
// nothing about who controls a constant.
//
// Reach (epic 27): production entry points are metric_entry_point rows of
// every kind but test, as in metric_flow_file.reach_prod. An entry point
// reaches a finding when its metric_flow_entry_file row for the finding's
// file is strong (either level) and
//   with a handler     (metric_entry_point.symbol_id) the handler's walk over
//                      strong metric_call_edge rows (STRONG_RESOLUTIONS)
//                      reaches the finding's enclosing function, or a
//                      function that encloses it (a closure runs with its
//                      parent): reach call. This holds at import level too:
//                      there the handler's file has no outgoing call edge,
//                      so the walk is the handler alone, and the rest of the
//                      file is not reached by it;
//   top-level match    (no enclosing function) in a file the entry point
//                      reaches runs when the file loads: reach import;
//   without a handler  (top-level code, an inline route handler) the entry
//                      point's file-level reach is all that is known: every
//                      match in a reached file, reach import (approximate,
//                      like metric_flow_file.approximate).
// entry_points_reached counts the entry points that reach the finding; reach
// is call when any of them reaches it by call, else import, else none. With
// no metric_flow_entry_file rows (no entry points, or epic 27 not run) every
// finding has reach none and 0, and the ladder stops at the same-function
// source.
//
// Suppression: a match with suppressed_inline is kept, with suppressed = 1
// and suppression inline. A finding a repo suppression rule matches (SECF-008:
// the rule id, and the path glob when the rule has one; the repo's
// "Suppressions" setting, START_RUN.securitySuppressions) is kept with
// suppressed = 1 and suppression repo. Inline wins the reason when both
// apply. The repo rules apply here only, to raw_security_match rows already
// stored, so changing them re-matches no blob. Nothing here stores source
// text (NFR-057).
import { loadCatalogues } from '../../shared/security/catalogue.js';
import { createSuppressionMatcher } from '../../shared/security/suppressionRules.js';
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';
import { STRONG_RESOLUTIONS } from './flowReach.js';

export const CONFIDENCE_STEPS = Object.freeze(['low', 'medium', 'high']);

/** Argument kinds reach may raise to high (and records as evidence). */
const REACH_PROMOTES = new Set(['nonliteral', 'interpolated', 'source']);

/** raw_symbol kinds whose body runs only when called. */
const FUNCTION_KINDS = new Set(['function', 'method']);

const down = (level) => CONFIDENCE_STEPS[Math.max(0, CONFIDENCE_STEPS.indexOf(level) - 1)];

/** The argument predicate a rule's matcher reports, or null when it has none. */
function predicateOf(rule) {
  const m = rule?.matcher ?? {};
  return m.argument?.predicate ?? m.predicate ?? null;
}

/**
 * The ladder for one match.
 *
 * @param {{argKind: 'literal'|'nonliteral'|'interpolated'|'source'|null, sanitised: boolean|0|1}} match
 * @param {{baseConfidence?: 'low'|'medium', reachPromotes?: boolean, matcher?: object}} rule
 * @param {{entryPointsReached?: number}} [reach]
 * @returns {{confidence: 'low'|'medium'|'high', evidence: string[]}|null} null = dropped (a literal the rule does not ask for)
 */
export function confidenceFor(match, rule, { entryPointsReached = 0 } = {}) {
  const kind = match.argKind ?? null;
  const base = rule?.baseConfidence ?? 'low';
  let confidence;
  const evidence = [];
  if (kind === null) {
    confidence = base;
    evidence.push('pattern');
  } else if (kind === 'literal') {
    if (!(predicateOf(rule) ?? []).includes('literal')) return null;
    confidence = base;
    evidence.push('literal');
  } else if (kind === 'source') {
    confidence = 'high';
    evidence.push('source');
  } else {
    confidence = 'medium';
    evidence.push(kind === 'interpolated' ? 'interpolated' : 'nonliteral');
  }
  if (entryPointsReached > 0 && REACH_PROMOTES.has(kind)) {
    evidence.push('reach');
    if (rule?.reachPromotes !== false) confidence = 'high';
  }
  if (match.sanitised) {
    confidence = down(confidence);
    evidence.push('sanitiser');
  }
  return { confidence, evidence };
}

/**
 * Reach of findings from production entry points.
 *
 * @param {{entries?: Array<{entryId: string, kind: string, path: string, symbolId: number|null}>,
 *          entryFiles?: Array<{entryId: string, path: string, level: 'call'|'import', strong: number}>,
 *          callEdges?: Array<{fromSymbolId: number, toSymbolId: number, resolution: string}>,
 *          symbols?: Array<{id: number, parentId: number|null, kind: string}>}} input
 *   metric_entry_point, metric_flow_entry_file and metric_call_edge rows of the
 *   commit, and the raw_symbol rows of the findings' symbols and their ancestors
 * @returns {(path: string, symbolId: number|null) => {entryPointsReached: number, reach: 'call'|'import'|'none'}}
 */
export function findingReach({ entries = [], entryFiles = [], callEdges = [], symbols = [] }) {
  const prod = entries.filter((e) => e.kind !== 'test');
  const prodIds = new Set(prod.map((e) => e.entryId));
  // path -> production entry points with a strong row for it.
  const byPath = new Map();
  const entryById = new Map(prod.map((e) => [e.entryId, e]));
  for (const r of entryFiles) {
    if (!prodIds.has(r.entryId) || Number(r.strong) !== 1) continue;
    if (!byPath.has(r.path)) byPath.set(r.path, []);
    byPath.get(r.path).push(entryById.get(r.entryId));
  }
  const callsFrom = new Map();
  for (const e of callEdges) {
    if (!STRONG_RESOLUTIONS.has(e.resolution)) continue;
    if (!callsFrom.has(e.fromSymbolId)) callsFrom.set(e.fromSymbolId, []);
    callsFrom.get(e.fromSymbolId).push(e.toSymbolId);
  }
  const symbolById = new Map(symbols.map((s) => [s.id, s]));

  const walks = new Map(); // handler symbol -> Set of symbols its strong walk reaches
  const reachedFrom = (start) => {
    if (!walks.has(start)) {
      const seen = new Set([start]);
      const stack = [start];
      while (stack.length > 0) {
        for (const to of callsFrom.get(stack.pop()) ?? []) {
          if (!seen.has(to)) {
            seen.add(to);
            stack.push(to);
          }
        }
      }
      walks.set(start, seen);
    }
    return walks.get(start);
  };

  /** The enclosing functions of a symbol, innermost first (the symbol itself when it is one). */
  const functionChain = (symbolId) => {
    const out = [];
    const seen = new Set();
    for (let s = symbolById.get(symbolId); s && !seen.has(s.id); s = symbolById.get(s.parentId)) {
      seen.add(s.id);
      if (FUNCTION_KINDS.has(s.kind)) out.push(s.id);
      if (s.parentId == null) break;
    }
    return out;
  };

  return (path, symbolId) => {
    const rows = byPath.get(path) ?? [];
    if (rows.length === 0) return { entryPointsReached: 0, reach: 'none' };
    const chain = symbolId == null ? [] : functionChain(symbolId);
    let count = 0;
    let byCall = false;
    for (const entry of rows) {
      if (entry.symbolId != null && chain.length > 0) {
        const reached = reachedFrom(entry.symbolId);
        if (chain.some((id) => reached.has(id))) {
          count++;
          byCall = true;
        }
      } else {
        // A top-level match, or an entry point with no handler: file-level reach.
        count++;
      }
    }
    return { entryPointsReached: count, reach: count === 0 ? 'none' : byCall ? 'call' : 'import' };
  };
}

/**
 * The commit's findings.
 *
 * @param {object} input
 * @param {Array<{path: string, language: string|null, ruleId: string, startLine: number, endLine: number,
 *                symbolId: number|null, argKind: string|null, sanitised: number|boolean,
 *                suppressedInline: number|boolean}>} input.matches  raw_security_match rows per commit path
 * @param {Map<string, object>} input.rules  catalogue rules by id
 * @param {Parameters<typeof findingReach>[0]['entries']} [input.entries]
 * @param {Parameters<typeof findingReach>[0]['entryFiles']} [input.entryFiles]
 * @param {Parameters<typeof findingReach>[0]['callEdges']} [input.callEdges]
 * @param {Parameters<typeof findingReach>[0]['symbols']} [input.symbols]
 * @param {Array<{ruleId: string, path?: string|null}>} [input.suppressions]  the repo's suppression rules (invalid ones ignored)
 * @returns {{findings: Array<{path: string, startLine: number, endLine: number, ruleId: string, language: string,
 *            cwe: string, owasp: string, severity: string, confidence: string, evidence: string,
 *            entryPointsReached: number, reach: string, symbolId: number|null, suppressed: 0|1,
 *            suppression: 'inline'|'repo'|null}>,
 *            stats: {matches: number, findings: number, droppedLiteral: number, unknownRule: number,
 *                    suppressed: number, suppressedInline: number, suppressedRepo: number, byConfidence: {high: number, medium: number, low: number}, reached: number}}}
 */
export function computeSecurityFindings({ matches = [], rules, entries = [], entryFiles = [], callEdges = [], symbols = [], suppressions = [] }) {
  const reachOf = findingReach({ entries, entryFiles, callEdges, symbols });
  const repoSuppressed = createSuppressionMatcher(suppressions);
  const stats = { matches: matches.length, findings: 0, droppedLiteral: 0, unknownRule: 0, suppressed: 0, suppressedInline: 0, suppressedRepo: 0, byConfidence: { high: 0, medium: 0, low: 0 }, reached: 0 };
  const findings = [];
  for (const m of matches) {
    const rule = rules.get(m.ruleId);
    if (!rule) {
      stats.unknownRule++;
      continue;
    }
    const reach = reachOf(m.path, m.symbolId ?? null);
    const ladder = confidenceFor({ argKind: m.argKind ?? null, sanitised: Boolean(m.sanitised) }, rule, reach);
    if (ladder === null) {
      stats.droppedLiteral++;
      continue;
    }
    const suppression = m.suppressedInline ? 'inline' : repoSuppressed(m.ruleId, m.path) ? 'repo' : null;
    const suppressed = suppression ? 1 : 0;
    findings.push({
      path: m.path,
      startLine: m.startLine,
      endLine: m.endLine,
      ruleId: m.ruleId,
      language: m.language ?? rule.language,
      cwe: JSON.stringify(rule.cwe),
      owasp: rule.owasp,
      severity: rule.severity,
      confidence: ladder.confidence,
      evidence: JSON.stringify(ladder.evidence),
      entryPointsReached: reach.entryPointsReached,
      reach: reach.reach,
      symbolId: m.symbolId ?? null,
      suppressed,
      suppression,
    });
    stats.findings++;
    stats.byConfidence[ladder.confidence]++;
    if (suppressed) {
      stats.suppressed++;
      if (suppression === 'inline') stats.suppressedInline++;
      else stats.suppressedRepo++;
    }
    if (reach.entryPointsReached > 0) stats.reached++;
  }
  return { findings, stats };
}

let bundledRules = null;

/** Rules by id from parsed catalogues (default: the bundled ones, loaded once). */
function rulesOf(catalogues) {
  if (!catalogues) {
    bundledRules ??= rulesOf(loadCatalogues().catalogues);
    return bundledRules;
  }
  const out = new Map();
  for (const c of catalogues) for (const r of c.rules) out.set(r.id, r);
  return out;
}

/**
 * Reads the commit's matches, entry points, flow rows and call edges and
 * works out its findings. Needs the commit's metric_entry_point,
 * metric_flow_entry_file and metric_call_edge rows, so Transform calls it
 * after writing those. Writes nothing.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, isExcludedPath?: (path: string) => boolean, catalogues?: object[],
 *          suppressions?: Array<{ruleId: string, path?: string|null}>}} options
 *   `catalogues`: parsed rule catalogues (default: the bundled ones); `suppressions`: the repo's
 *   suppression rules (SECF-008), default none
 * @returns {ReturnType<typeof computeSecurityFindings>}
 */
export function loadSecurityFindings(db, { commitSha, isExcludedPath = () => false, catalogues = null, suppressions = [] }) {
  const matches = db
    .prepare(
      `SELECT t.path, b.language, m.rule_id AS ruleId, m.start_line AS startLine, m.end_line AS endLine,
              m.symbol_id AS symbolId, m.arg_kind AS argKind, m.sanitised, m.suppressed_inline AS suppressedInline
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
         JOIN raw_security_match m ON m.blob_sha = t.blob_sha
        WHERE t.commit_sha = ? AND COALESCE(b.is_generated, 0) = 0
        ORDER BY t.path, m.start_line, m.end_line, m.rule_id, m.id`,
    )
    .all(commitSha)
    .filter((m) => !isGeneratedPath(m.path) && !isExcludedPath(m.path));
  if (matches.length === 0) return computeSecurityFindings({ matches, rules: new Map() });

  const entries = db
    .prepare('SELECT entry_id AS entryId, kind, path, symbol_id AS symbolId FROM metric_entry_point WHERE commit_sha = ?')
    .all(commitSha);
  const entryFiles = db
    .prepare('SELECT entry_id AS entryId, path, level, strong FROM metric_flow_entry_file WHERE commit_sha = ?')
    .all(commitSha);
  const callEdges = entryFiles.length
    ? db
        .prepare('SELECT from_symbol_id AS fromSymbolId, to_symbol_id AS toSymbolId, resolution FROM metric_call_edge WHERE commit_sha = ?')
        .all(commitSha)
    : [];

  // The findings' symbols and their ancestors.
  const symbolStmt = db.prepare('SELECT id, parent_id AS parentId, kind FROM raw_symbol WHERE id = ?');
  const symbols = new Map();
  for (const m of matches) {
    for (let id = m.symbolId; id != null && !symbols.has(id); ) {
      const s = symbolStmt.get(id);
      if (!s) break;
      symbols.set(id, s);
      id = s.parentId;
    }
  }

  return computeSecurityFindings({
    matches,
    rules: rulesOf(catalogues),
    entries,
    entryFiles,
    callEdges,
    symbols: [...symbols.values()],
    suppressions,
  });
}
