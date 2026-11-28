// Read-only anti-pattern finding queries (XLAP-020, epic 41 §3.7 / §7, FR-210,
// FR-211, FR-213) over metric_antipattern_finding, scoped to one commit.
// Nothing writes.
//
// - Shown: unsuppressed findings at `warning` or `default` maturity; `audit`
//   ones only when the caller passes includeAudit: true (the developer
//   setting), marked unverified. Dismissed fingerprints are dropped through
//   the shared helper, notDismissed() (antipatternDismissals.js), so a
//   dismissal hides a finding at once.
// - One read (shownFindings) feeds the list, the stat strip and the groups, so
//   their counts always agree.
// - Order, by consequence (§3.7): production reach (call, then import, then
//   none; then more entry points first), then severity (error first), then
//   changed since the last snapshot first, then path, line and rule.
// - Changed since the last snapshot: the previous analysed raw_snapshot
//   (analysed_at, then committed_at, as trends) exists and either has no
//   finding with this fingerprint, or the finding's file has another blob
//   there. With no previous snapshot nothing is changed.
// - Noise budget: Transform keeps one finding of a rule over its budget as the
//   summary row (its evidence ends with {"kind":"noise_budget",...}) and
//   suppresses the rest. Here that row is kind 'noise_budget' with
//   noiseBudget: {findings, budget, hidden}; the marker is taken out of its
//   evidence. It counts as one row everywhere.
// - Rule message and fix come from the bundled catalogue; a rule the catalogue
//   no longer has keeps null for both.
// - An unknown or unanalysed commit answers zero counts and empty lists.
import { loadAntipatternCatalogue, THEMES } from '../../shared/antipatterns/catalogue.js';
import { notDismissed } from './antipatternDismissals.js';

export const DEFAULT_ANTIPATTERN_LIMIT = 5000;
export const MAX_ANTIPATTERN_LIMIT = 100_000;

const REACH_ORDER = ['call', 'import', 'none'];
const SEVERITY_ORDER = ['error', 'warning'];
const SHOWN_MATURITIES = ['warning', 'default'];
const AUDIT = 'audit';

const rankOf = (order) => {
  const m = new Map(order.map((v, i) => [v, i]));
  return (v) => m.get(v) ?? m.size;
};
const reachRank = rankOf(REACH_ORDER);
const severityRank = rankOf(SEVERITY_ORDER);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

let catalogue = null;
/** The bundled catalogue (loaded once); an empty one when it fails to load. */
function catalogueOf() {
  if (catalogue === null) {
    try {
      catalogue = loadAntipatternCatalogue();
    } catch {
      catalogue = { rules: [], byId: new Map(), languages: [], maturityOf: () => AUDIT };
    }
  }
  return catalogue;
}
/** Catalogue rule by id; null when unknown or the catalogue fails to load. */
const ruleOf = (ruleId) => catalogueOf().byId.get(ruleId) ?? null;

/**
 * What the panel's empty state says was checked (XLAP-021, §1 / §6): the
 * functions in the commit's non-test files of a language the rules run on,
 * and the rules with at least one language at a shown maturity. Functions are
 * every raw_function row, nested ones included: metric_file.function_count
 * counts only non-nested functions (SCORE-001).
 */
function checkedCounts(db, commitSha, includeAudit) {
  const { rules, languages, maturityOf } = catalogueOf();
  const shown = includeAudit ? [...SHOWN_MATURITIES, AUDIT] : SHOWN_MATURITIES;
  const ruleCount = rules.filter((r) => languages.some((l) => shown.includes(maturityOf(r.id, l)))).length;
  const functions =
    languages.length === 0
      ? 0
      : db
          .prepare(
            `SELECT count(r.symbol_id) FROM metric_file f
              JOIN raw_tree_entry t ON t.commit_sha = f.commit_sha AND t.path = f.path
              JOIN raw_function r ON r.blob_sha = t.blob_sha
              WHERE f.commit_sha = ? AND f.is_test = 0 AND f.language IN (${languages.map(() => '?').join(', ')})`,
          )
          .pluck()
          .get(commitSha, ...languages);
  return { functions, rules: ruleCount };
}

function clampLimit(value) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n) || n < 1) return DEFAULT_ANTIPATTERN_LIMIT;
  return Math.min(MAX_ANTIPATTERN_LIMIT, Math.floor(n));
}

function parseEvidence(text) {
  try {
    const v = JSON.parse(text ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** The previous analysed snapshot's sha, or null (first analysis or unknown commit). */
function previousSnapshotSha(db, commitSha) {
  const current = db.prepare('SELECT analysed_at, committed_at FROM raw_snapshot WHERE commit_sha = ?').get(commitSha);
  if (!current) return null;
  return (
    db
      .prepare(
        `SELECT commit_sha FROM raw_snapshot
          WHERE commit_sha <> @sha
            AND (analysed_at < @analysedAt OR (analysed_at = @analysedAt AND committed_at < @committedAt))
          ORDER BY analysed_at DESC, committed_at DESC, commit_sha
          LIMIT 1`,
      )
      .pluck()
      .get({ sha: commitSha, analysedAt: current.analysed_at, committedAt: current.committed_at }) ?? null
  );
}

function toFinding(r, changed) {
  const evidence = parseEvidence(r.evidence);
  const marker = evidence.length > 0 && evidence[evidence.length - 1]?.kind === 'noise_budget' ? evidence.pop() : null;
  const rule = ruleOf(r.rule_id);
  const findings = Number(marker?.findings) || 0;
  return {
    id: r.id,
    kind: marker ? 'noise_budget' : 'finding',
    ruleId: r.rule_id,
    theme: r.theme,
    category: r.category,
    language: r.language,
    path: r.path,
    startLine: r.start_line,
    endLine: r.end_line,
    severity: r.severity,
    maturity: r.maturity,
    unverified: r.maturity === AUDIT,
    confidence: r.confidence,
    message: rule?.message ?? null,
    fix: rule?.fix ?? null,
    evidence,
    entryPointsReached: r.entry_points_reached,
    reach: r.reach,
    symbolId: r.symbol_id ?? null,
    fingerprint: r.fingerprint,
    suppressed: r.suppressed === 1,
    changed,
    noiseBudget: marker ? { findings, budget: Number(marker.budget) || 0, hidden: Math.max(0, findings - 1) } : null,
  };
}

const byConsequence = (a, b) =>
  reachRank(a.reach) - reachRank(b.reach) ||
  b.entryPointsReached - a.entryPointsReached ||
  severityRank(a.severity) - severityRank(b.severity) ||
  (a.changed === b.changed ? 0 : a.changed ? -1 : 1) ||
  cmp(a.path, b.path) ||
  a.startLine - b.startLine ||
  cmp(a.ruleId, b.ruleId) ||
  a.id - b.id;

/**
 * The commit's shown findings, in consequence order: the one read behind the
 * list, the stat and the groups.
 */
function shownFindings(db, commitSha, includeAudit) {
  const maturities = includeAudit ? [...SHOWN_MATURITIES, AUDIT] : SHOWN_MATURITIES;
  const rows = db
    .prepare(
      `SELECT f.id, f.path, f.start_line, f.end_line, f.rule_id, f.theme, f.category, f.language, f.severity, f.maturity,
              f.confidence, f.evidence, f.entry_points_reached, f.reach, f.symbol_id, f.fingerprint, f.suppressed
         FROM metric_antipattern_finding AS f
        WHERE f.commit_sha = ? AND f.suppressed = 0
          AND f.maturity IN (${maturities.map(() => '?').join(', ')})
          AND ${notDismissed('f')}`,
    )
    .all(commitSha, ...maturities);

  const previousCommitSha = previousSnapshotSha(db, commitSha);
  let isChanged = () => false;
  if (previousCommitSha && rows.length > 0) {
    const before = new Set(
      db.prepare('SELECT fingerprint FROM metric_antipattern_finding WHERE commit_sha = ?').pluck().all(previousCommitSha),
    );
    const blobs = (sha) => new Map(db.prepare('SELECT path, blob_sha FROM raw_tree_entry WHERE commit_sha = ?').raw().all(sha));
    const now = blobs(commitSha);
    const then = blobs(previousCommitSha);
    isChanged = (r) => !before.has(r.fingerprint) || now.get(r.path) !== then.get(r.path);
  }
  return { previousCommitSha, findings: rows.map((r) => toFinding(r, isChanged(r))).sort(byConsequence) };
}

const auditOn = (options) => options?.includeAudit === true;

/**
 * Whether a finding query includes `audit` findings (XLAP-024, FR-213): on when
 * the developer setting is on, or when the caller explicitly passes
 * includeAudit: true. Only a real `true` counts for either.
 *
 * @param {boolean} developerSetting  settings.getShowAuditFindings()
 * @param {{includeAudit?: boolean}} [options]
 * @returns {boolean}
 */
export function includeAuditFor(developerSetting, options) {
  return developerSetting === true || auditOn(options);
}

/**
 * The Anti-patterns panel list, in consequence order.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{includeAudit?: boolean, limit?: number}} [options]
 *   includeAudit: true (the developer setting) adds `audit` findings, unverified.
 * @returns {{commitSha: string, previousCommitSha: string|null, includeAudit: boolean, total: number,
 *           findings: Array<{id: number, kind: 'finding'|'noise_budget', ruleId: string, theme: string,
 *             category: string, language: string, path: string, startLine: number, endLine: number,
 *             severity: string, maturity: string, unverified: boolean, confidence: string,
 *             message: string|null, fix: string|null, evidence: object[], entryPointsReached: number,
 *             reach: 'call'|'import'|'none', symbolId: number|null, fingerprint: string, suppressed: false,
 *             changed: boolean, noiseBudget: {findings: number, budget: number, hidden: number}|null}>}}
 *   total counts the shown findings before the limit.
 */
export function getAntipatternFindings(db, commitSha, options = {}) {
  const includeAudit = auditOn(options);
  const { previousCommitSha, findings } = shownFindings(db, commitSha, includeAudit);
  return { commitSha, previousCommitSha, includeAudit, total: findings.length, findings: findings.slice(0, clampLimit(options.limit)) };
}

/**
 * The Anti-patterns stat strip over the shown findings, plus how many of the
 * commit's findings are dismissed.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{includeAudit?: boolean}} [options]
 * @returns {{commitSha: string, previousCommitSha: string|null, includeAudit: boolean, total: number,
 *           changed: number, reached: number, dismissed: number, noiseBudgetRules: number,
 *           checked: {functions: number, rules: number},
 *           byTheme: Record<string, number>, bySeverity: {error: number, warning: number},
 *           byMaturity: {default: number, warning: number, audit?: number}}}
 *   byTheme has every catalogue theme (0 when none); audit is in byMaturity
 *   only with includeAudit. checked (XLAP-021, the empty state) counts the
 *   functions in non-test files of the catalogue's languages and the rules
 *   with a language at a shown maturity.
 */
export function getAntipatternStats(db, commitSha, options = {}) {
  const includeAudit = auditOn(options);
  const { previousCommitSha, findings } = shownFindings(db, commitSha, includeAudit);
  const byTheme = Object.fromEntries(THEMES.map((t) => [t, 0]));
  const bySeverity = Object.fromEntries(SEVERITY_ORDER.map((s) => [s, 0]));
  const byMaturity = { default: 0, warning: 0, ...(includeAudit ? { audit: 0 } : {}) };
  let changed = 0;
  let reached = 0;
  let noiseBudgetRules = 0;
  for (const f of findings) {
    byTheme[f.theme] = (byTheme[f.theme] ?? 0) + 1;
    bySeverity[f.severity] = (bySeverity[f.severity] ?? 0) + 1;
    byMaturity[f.maturity] = (byMaturity[f.maturity] ?? 0) + 1;
    if (f.changed) changed++;
    if (f.entryPointsReached > 0) reached++;
    if (f.kind === 'noise_budget') noiseBudgetRules++;
  }
  const dismissed = db
    .prepare(`SELECT COUNT(*) FROM metric_antipattern_finding AS f WHERE f.commit_sha = ? AND NOT ${notDismissed('f')}`)
    .pluck()
    .get(commitSha);
  return {
    commitSha,
    previousCommitSha,
    includeAudit,
    total: findings.length,
    changed,
    reached,
    dismissed,
    noiseBudgetRules,
    checked: checkedCounts(db, commitSha, includeAudit),
    byTheme,
    bySeverity,
    byMaturity,
  };
}

/** Groups items by key, keeping first-appearance order. */
function groupBy(items, keyOf) {
  const out = new Map();
  for (const item of items) {
    const k = keyOf(item);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(item);
  }
  return out;
}

/**
 * The Anti-patterns panel groups: theme → rule → file, each level in the
 * order of its most consequential finding, with the noise-budget summary rows.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{includeAudit?: boolean}} [options]
 * @returns {{commitSha: string, previousCommitSha: string|null, includeAudit: boolean, total: number,
 *           themes: Array<{theme: string, count: number, rules: Array<{ruleId: string, count: number,
 *             severity: string, maturity: string, unverified: boolean, message: string|null, fix: string|null,
 *             noiseBudget: {findings: number, budget: number, hidden: number}|null,
 *             files: Array<{path: string, count: number, findings: ReturnType<typeof getAntipatternFindings>['findings']}>}>}>,
 *           noiseBudget: Array<{id: number, ruleId: string, theme: string, path: string, startLine: number,
 *             findings: number, budget: number, hidden: number, label: string}>}}
 */
export function getAntipatternGroups(db, commitSha, options = {}) {
  const includeAudit = auditOn(options);
  const { previousCommitSha, findings } = shownFindings(db, commitSha, includeAudit);
  const themes = [...groupBy(findings, (f) => f.theme)].map(([theme, inTheme]) => ({
    theme,
    count: inTheme.length,
    rules: [...groupBy(inTheme, (f) => f.ruleId)].map(([ruleId, inRule]) => {
      const summary = inRule.find((f) => f.kind === 'noise_budget') ?? null;
      return {
        ruleId,
        count: inRule.length,
        severity: inRule[0].severity,
        maturity: inRule[0].maturity,
        unverified: inRule.some((f) => f.unverified),
        message: inRule[0].message,
        fix: inRule[0].fix,
        noiseBudget: summary ? summary.noiseBudget : null,
        files: [...groupBy(inRule, (f) => f.path)].map(([filePath, inFile]) => ({ path: filePath, count: inFile.length, findings: inFile })),
      };
    }),
  }));
  const noiseBudget = findings
    .filter((f) => f.kind === 'noise_budget')
    .map((f) => ({
      id: f.id,
      ruleId: f.ruleId,
      theme: f.theme,
      path: f.path,
      startLine: f.startLine,
      ...f.noiseBudget,
      label: `${f.noiseBudget.findings} findings of ${f.ruleId}, over its noise budget of ${f.noiseBudget.budget}: shown as one row`,
    }));
  return { commitSha, previousCommitSha, includeAudit, total: findings.length, themes, noiseBudget };
}
