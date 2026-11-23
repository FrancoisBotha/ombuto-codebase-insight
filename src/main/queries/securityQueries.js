// Read-only security findings queries (SECF-010, epic 29 §3 Queries and IPC)
// over metric_security_finding, scoped to one commit. Nothing writes.
//
// - Rule title, message and fix come from the bundled rule catalogue
//   (src/shared/security/rules, loaded once). A rule the catalogue no longer
//   has keeps its rule id as title, with no message or fix.
// - Suppressed findings (suppressed = 1) are kept and counted, but hidden by
//   default: stats count them apart, the findings list shows them only behind
//   the suppressed filter, the gutter counts them only.
// - Reaching entry points (the detail) follow the SECF-007 rule
//   (findingReach in src/worker/transform/securityFindings.js): production
//   entry points (every kind but test) with a strong metric_flow_entry_file
//   row for the finding's file; one with a handler reaches by call when its
//   strong metric_call_edge walk reaches an enclosing function of the finding,
//   otherwise not at all; one without a handler, or any for a top-level
//   finding, reaches by import (file-level only).
// - An unknown or unanalysed commit answers zero counts and empty lists,
//   never an error; an unknown finding id answers null.
import { loadCatalogues } from '../../shared/security/catalogue.js';
import { STRONG_RESOLUTIONS } from '../../worker/transform/flowReach.js';
import { FLOW_KIND_ORDER } from './flowQueries.js';

export const DEFAULT_SECURITY_LIMIT = 5000;
export const MAX_SECURITY_LIMIT = 100_000;

export const SEVERITIES = Object.freeze(['critical', 'high', 'medium', 'low']);
export const CONFIDENCES = Object.freeze(['high', 'medium', 'low']);

/** OWASP Top 10 (2021) category names by id. */
export const OWASP_NAMES = Object.freeze({
  A01: 'Broken Access Control',
  A02: 'Cryptographic Failures',
  A03: 'Injection',
  A04: 'Insecure Design',
  A05: 'Security Misconfiguration',
  A06: 'Vulnerable and Outdated Components',
  A07: 'Identification and Authentication Failures',
  A08: 'Software and Data Integrity Failures',
  A09: 'Security Logging and Monitoring Failures',
  A10: 'Server-Side Request Forgery',
});

const FUNCTION_KINDS = new Set(['function', 'method']);
const TEST_KIND = 'test';

const SEVERITY_RANK = new Map(SEVERITIES.map((s, i) => [s, i]));
const CONFIDENCE_RANK = new Map(CONFIDENCES.map((c, i) => [c, i]));
const KIND_RANK = new Map(FLOW_KIND_ORDER.map((k, i) => [k, i]));

let rulesById = null;
/** Catalogue rule by id (loaded once); null when unknown or the catalogue fails to load. */
function ruleOf(ruleId) {
  if (rulesById === null) {
    try {
      rulesById = new Map(loadCatalogues().catalogues.flatMap((c) => c.rules.map((r) => [r.id, r])));
    } catch {
      rulesById = new Map();
    }
  }
  return rulesById.get(ruleId) ?? null;
}

function clampLimit(value) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n) || n < 1) return DEFAULT_SECURITY_LIMIT;
  return Math.min(MAX_SECURITY_LIMIT, Math.floor(n));
}

function jsonList(text) {
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** A filter value as a list of strings; null = no filter. */
function filterList(value) {
  const list = (Array.isArray(value) ? value : [value]).filter((v) => typeof v === 'string' && v !== '');
  return list.length > 0 ? new Set(list) : null;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const rank = (map, v) => map.get(v) ?? map.size;

/** Confidence (high first), then severity (critical first), then path, line and rule. */
const byConfidenceThenSeverity = (a, b) =>
  rank(CONFIDENCE_RANK, a.confidence) - rank(CONFIDENCE_RANK, b.confidence) ||
  rank(SEVERITY_RANK, a.severity) - rank(SEVERITY_RANK, b.severity) ||
  cmp(a.path, b.path) ||
  a.startLine - b.startLine ||
  cmp(a.ruleId, b.ruleId) ||
  a.id - b.id;

const FINDING_COLUMNS = `id, path, start_line, end_line, rule_id, language, cwe, owasp, severity, confidence,
  evidence, entry_points_reached, reach, symbol_id, suppressed, suppression`;

function toFinding(r) {
  return {
    id: r.id,
    ruleId: r.rule_id,
    title: ruleOf(r.rule_id)?.title ?? r.rule_id,
    language: r.language,
    path: r.path,
    startLine: r.start_line,
    endLine: r.end_line,
    cwe: jsonList(r.cwe),
    owasp: r.owasp,
    severity: r.severity,
    confidence: r.confidence,
    evidence: jsonList(r.evidence),
    entryPointsReached: r.entry_points_reached,
    reach: r.reach,
    symbolId: r.symbol_id ?? null,
    suppressed: r.suppressed === 1,
    suppression: r.suppression ?? null,
  };
}

function allFindings(db, commitSha) {
  return db.prepare(`SELECT ${FINDING_COLUMNS} FROM metric_security_finding WHERE commit_sha = ?`).all(commitSha).map(toFinding);
}

const countsList = (map, key) =>
  [...map.entries()].map(([k, count]) => ({ [key]: k, count })).sort((a, b) => b.count - a.count || cmp(a[key], b[key]));

/**
 * The Security screen stat strip: unsuppressed findings by severity,
 * confidence, CWE and language, and the suppressed count.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{commitSha: string, total: number, suppressed: number,
 *           bySeverity: {critical: number, high: number, medium: number, low: number},
 *           byConfidence: {high: number, medium: number, low: number},
 *           byCwe: Array<{cwe: string, count: number}>, byLanguage: Array<{language: string, count: number}>}}
 *   byCwe counts a finding once per CWE id it carries; byCwe / byLanguage are
 *   by count (most first), then id.
 */
export function getSecurityStats(db, commitSha) {
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0]));
  const byConfidence = Object.fromEntries(CONFIDENCES.map((c) => [c, 0]));
  const cwe = new Map();
  const language = new Map();
  let total = 0;
  let suppressed = 0;
  for (const f of allFindings(db, commitSha)) {
    if (f.suppressed) {
      suppressed++;
      continue;
    }
    total++;
    if (f.severity in bySeverity) bySeverity[f.severity]++;
    if (f.confidence in byConfidence) byConfidence[f.confidence]++;
    for (const id of new Set(f.cwe)) cwe.set(id, (cwe.get(id) ?? 0) + 1);
    language.set(f.language, (language.get(f.language) ?? 0) + 1);
  }
  return {
    commitSha,
    total,
    suppressed,
    bySeverity,
    byConfidence,
    byCwe: countsList(cwe, 'cwe'),
    byLanguage: countsList(language, 'language'),
  };
}

/**
 * The Security findings table, sorted by confidence then severity (then path
 * and line).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{severity?: string|string[], confidence?: string|string[], cwe?: string|string[],
 *          language?: string|string[], rule?: string|string[], suppressed?: boolean|'all', limit?: number}} [options]
 *   Each filter takes a value or a list (any of them). suppressed: false or
 *   absent = unsuppressed only, true = suppressed only, 'all' = both.
 * @returns {{commitSha: string, total: number, findings: Array<{id: number, ruleId: string, title: string,
 *           language: string, path: string, startLine: number, endLine: number, cwe: string[], owasp: string,
 *           severity: string, confidence: string, evidence: string[], entryPointsReached: number,
 *           reach: 'call'|'import'|'none', symbolId: number|null, suppressed: boolean, suppression: 'inline'|'repo'|null}>}}
 *   total counts the filtered findings before the limit.
 */
export function getSecurityFindings(db, commitSha, options = {}) {
  const severity = filterList(options.severity);
  const confidence = filterList(options.confidence);
  const cwe = filterList(options.cwe);
  const language = filterList(options.language);
  const rule = filterList(options.rule);
  const suppressed = options.suppressed === 'all' ? null : options.suppressed === true;

  const matched = allFindings(db, commitSha)
    .filter(
      (f) =>
        (suppressed === null || f.suppressed === suppressed) &&
        (!severity || severity.has(f.severity)) &&
        (!confidence || confidence.has(f.confidence)) &&
        (!cwe || f.cwe.some((c) => cwe.has(c))) &&
        (!language || language.has(f.language)) &&
        (!rule || rule.has(f.ruleId)),
    )
    .sort(byConfidenceThenSeverity);

  return { commitSha, total: matched.length, findings: matched.slice(0, clampLimit(options.limit)) };
}

/** The enclosing functions of a symbol, innermost first (the symbol itself when it is one). */
function functionChain(db, symbolId) {
  const get = db.prepare('SELECT id, parent_id, kind FROM raw_symbol WHERE id = ?');
  const out = [];
  const seen = new Set();
  for (let s = get.get(symbolId); s && !seen.has(s.id); s = s.parent_id == null ? null : get.get(s.parent_id)) {
    seen.add(s.id);
    if (FUNCTION_KINDS.has(s.kind)) out.push(s.id);
  }
  return out;
}

/** Production entry points reaching the finding, call reach first, then kind order and location. */
function reachingEntryPoints(db, commitSha, finding) {
  const rows = db
    .prepare(
      `SELECT e.entry_id, e.kind, e.rule, e.label, e.path, e.line, e.symbol_id
       FROM metric_flow_entry_file f
       JOIN metric_entry_point e ON e.commit_sha = f.commit_sha AND e.entry_id = f.entry_id
       WHERE f.commit_sha = ? AND f.path = ? AND f.strong = 1 AND e.kind <> ?`,
    )
    .all(commitSha, finding.path, TEST_KIND);
  if (rows.length === 0) return [];

  const chain = finding.symbolId == null ? [] : functionChain(db, finding.symbolId);
  const resolutions = [...STRONG_RESOLUTIONS];
  const walk =
    chain.length === 0
      ? null
      : db.prepare(
          `WITH RECURSIVE walk(id) AS (
             SELECT ?
             UNION
             SELECT c.to_symbol_id FROM metric_call_edge c JOIN walk w ON c.from_symbol_id = w.id
             WHERE c.commit_sha = ? AND c.resolution IN (${resolutions.map(() => '?').join(', ')})
           )
           SELECT 1 AS hit FROM walk WHERE id IN (${chain.map(() => '?').join(', ')}) LIMIT 1`,
        );

  const out = [];
  for (const r of rows) {
    let reach = 'import';
    if (r.symbol_id != null && walk) {
      if (!walk.get(r.symbol_id, commitSha, ...resolutions, ...chain)) continue;
      reach = 'call';
    }
    out.push({ entryId: r.entry_id, kind: r.kind, rule: r.rule, label: r.label, path: r.path, line: r.line, reach });
  }
  return out.sort(
    (a, b) =>
      (a.reach === 'call' ? 0 : 1) - (b.reach === 'call' ? 0 : 1) ||
      rank(KIND_RANK, a.kind) - rank(KIND_RANK, b.kind) ||
      cmp(a.path, b.path) ||
      (a.line ?? 0) - (b.line ?? 0) ||
      cmp(a.entryId, b.entryId),
  );
}

/**
 * The finding detail panel: the list fields plus the rule's message and fix,
 * the OWASP category name, the enclosing symbol and the reaching entry points.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {number} id  metric_security_finding.id
 * @returns {null | (ReturnType<typeof getSecurityFindings>['findings'][number] & {
 *           message: string|null, fix: string|null, owaspName: string|null,
 *           symbol: {id: number, name: string, qualifiedName: string|null, kind: string, startLine: number, endLine: number}|null,
 *           entryPoints: Array<{entryId: string, kind: string, rule: string, label: string, path: string,
 *             line: number|null, reach: 'call'|'import'}>})}
 *   null for an unknown id or a finding of another commit.
 */
export function getSecurityFinding(db, commitSha, id) {
  const row = db.prepare(`SELECT ${FINDING_COLUMNS} FROM metric_security_finding WHERE commit_sha = ? AND id = ?`).get(commitSha, id);
  if (!row) return null;
  const finding = toFinding(row);
  const rule = ruleOf(finding.ruleId);
  const sym =
    finding.symbolId == null
      ? null
      : db.prepare('SELECT id, name, qualified_name, kind, start_line, end_line FROM raw_symbol WHERE id = ?').get(finding.symbolId);
  return {
    ...finding,
    message: rule?.message ?? null,
    fix: rule?.fix ?? null,
    owaspName: OWASP_NAMES[finding.owasp] ?? null,
    symbol: sym
      ? { id: sym.id, name: sym.name, qualifiedName: sym.qualified_name ?? null, kind: sym.kind, startLine: sym.start_line, endLine: sym.end_line }
      : null,
    entryPoints: reachingEntryPoints(db, commitSha, finding),
  };
}

/**
 * The Files gutter: one file's unsuppressed finding lines, by line, with the
 * file's suppressed count.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @returns {{path: string, suppressed: number, lines: Array<{id: number, line: number, startLine: number,
 *           endLine: number, ruleId: string, title: string, severity: string, confidence: string}>}}
 *   line is the start line (the gutter marker).
 */
export function getFileSecurityLines(db, commitSha, filePath) {
  const rows = db
    .prepare(
      `SELECT id, start_line, end_line, rule_id, severity, confidence, suppressed FROM metric_security_finding
       WHERE commit_sha = ? AND path = ? ORDER BY start_line, rule_id, id`,
    )
    .all(commitSha, filePath);
  let suppressed = 0;
  const lines = [];
  for (const r of rows) {
    if (r.suppressed === 1) {
      suppressed++;
      continue;
    }
    lines.push({
      id: r.id,
      line: r.start_line,
      startLine: r.start_line,
      endLine: r.end_line,
      ruleId: r.rule_id,
      title: ruleOf(r.rule_id)?.title ?? r.rule_id,
      severity: r.severity,
      confidence: r.confidence,
    });
  }
  return { path: filePath, suppressed, lines };
}
