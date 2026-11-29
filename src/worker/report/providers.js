// Sub-score and risk providers for the Load reporting stage (FR-029/030,
// src/worker/stages/loadReporting.js). Plain lists: a later epic adds a
// sub-score or a risk by appending a provider here (and, for a sub-score, its
// weight in src/shared/report/healthScore.js), without editing the stage.
//
// Sub-score provider: `{ key, label, compute(ctx) }`. `key` is
// report_subscore.score_key and must have a weight in WEIGHTS. `compute`
// returns `{ score: 0..100, detail: object }`, or null when its inputs are
// missing (history or blame unavailable, nothing parsed): the sub-score is
// then not written and is left out of the health score.
//
// Risk provider: `{ id, collect(ctx) }`. `collect` returns a list of
// `{ category, severity, score?, title, detail, targetKind, targetRef }` (see
// report_risk in docs/Data Model/Schema.ddl); `detail` is computed text,
// never AI. `score` (default 0, higher = worse) orders risks only inside one
// category: scores of different providers are not comparable. The stage
// ranks the risks with rankRisks (loadReporting.js, epic 45 FR-221): by
// severity, then the risk's position inside its category (severity, score,
// target), then RISK_CATEGORY_PRIORITY; at most RISK_CATEGORY_CAP per category
// (relaxed only to fill the list) and RISK_LIMIT in all.
//
// Severity calibration (KRISK-003, FR-222): an ownership risk is critical only
// for a siloed, large file that is also a top OWNERSHIP_CRITICAL_HOTSPOT_RANK
// hotspot (high otherwise); an untested hotspot is critical up to rank
// UNTESTED_HOTSPOT_CRITICAL_RANK, high below.
//
// Structure (MODST-005, FR-041): the 'structure' sub-score (code outside
// import cycles, from metric_module), cycle risks (one per metric_cycle row)
// and hidden-coupling risks (the strongest metric_cochange pairs with
// has_import_edge = 0), both category 'structure'. Hidden coupling (the
// sub-score's hidden_coupling_pairs and the risks) is between two fileRole
// 'source' files only (STRAC-006, FR-238); a risk also needs
// HIDDEN_COUPLING_MIN_CO_COMMITS shared commits.
//
// Quality (CQUAL-006, FR-048): the 'quality' sub-score (duplication, dead
// code, anti-patterns, TODOs and test mapping, qualityScore; anti-patterns
// count once per distinct (path, rule_id) at the highest severity, over
// `default`, high-confidence, unsuppressed findings not dismissed (read
// through notDismissed(), XLAP-026); smells are shown but not scored), large
// duplication cluster risks and untested hotspot risks (report_hotspot files
// with has_test = 0), both category 'quality'. Duplication follows the
// verified query contract (DUPACC-006): the sub-score uses the Code Quality
// coverage, risks rank verified groups of the current algorithm version by
// shared tokens and name their stored match kind; legacy rows never count.
//
// Dependencies (DEPHL-007, FR-055): the 'dependencies' sub-score
// (dependencyScore over the checked metric_dependency rows; none when every
// package is not_checked) and risks of category 'dependency' targeting the
// package version (target_kind 'package', target_ref package@version):
// critical/high advisories, deprecated direct dependencies and licence flags.
//
// Secrets (SECRT-004, FR-060, NFR-015): the 'secrets' sub-score (secretScore
// over metric_secret_finding; none when ctx.secretScan === false, the scan was
// off for the run) and risks of category 'secret' targeting the finding
// (target_kind 'secret', target_ref metric_secret_finding.id): critical for
// provider-key rules, high (WARNING level) for entropy-only hits. Risk text
// carries the stored masked preview only, never the value. Findings the user
// dismissed (QFP-007, FR-255) are left out of both (secretRows).
//
// Security (SECF-009, epic 29): risks of category 'security' targeting the
// finding's lines (target_kind 'security_finding', target_ref
// `path:start-end`): the top high-confidence, unsuppressed rows of
// metric_security_finding, at the rule's severity. No sub-score.
//
// Ownership (OVHS-006, FR-150): single-owner risks (category 'ownership') are
// raised only for source files, files a test can map to that are not tests
// (KRISK-001, FR-220). The 'ownership' sub-score and the single-owner
// risks are left out when ctx.ownershipRisks === false (the repo's
// "single-owner risks" setting, resolved by the stage: 'auto' is off with at
// most one human identity in the history window, see historyWindowAuthorCount).
// Identities (AUTHID-007, epic 46 FR-225 / FR-227): owners and author counts
// are human identities (metric_author); the sub-score covers source files with
// a bus factor, bus factor 0 ("no human owner") scoring no credit, and such a
// source file raises a "No human owner" risk instead of "Single owner".
//
// The hotspot provider (HOTSPOT_PROVIDER, one) ranks report_hotspot.
//
// `ctx` is `{ db, commitSha, files, hotspots, secretScan, ownershipRisks }`: `files` are the commit's
// metric_file rows (camelCase, ordered by path), loaded once by the stage;
// `hotspots` is the HOTSPOT_PROVIDER ranking the stage writes to
// report_hotspot (with `rank`, 1-based); `secretScan` is false when the run's
// "Secret scan" setting was off (default true); `ownershipRisks` is false when
// single-owner files do not count as risks (default true). Providers read metric_* / raw_*
// only: no parsing, no git.
import {
  churnConcentrationScore,
  complexityScore,
  dependencyScore,
  ownershipBusFactorScore,
  qualityScore,
  secretScore,
  structureScore,
} from '../../shared/report/healthScore.js';
import { SECRET_RULES, SEVERITY_ENTROPY } from '../../shared/secretRules.js';
import { loadCatalogues } from '../../shared/security/catalogue.js';
import { formatSecurityRef } from '../../shared/report/securityRef.js';
import { churnComplexityScore, compareRankValues, hotspotReason, inHotspotScope } from '../../shared/history/hotspotMetrics.js';
import { computeDuplicationCoverage, duplicationAnalysisOf, isCurrentAnalysis } from '../../shared/duplication/coverage.js';
import { DUPLICATION_VERSION, groupMatchKind } from '../../shared/duplication/contract.js';
import { duplicationIncompleteText } from '../../shared/report/duplicationText.js';
import { BAND_CUTOFFS, bandOf } from '../transform/complexityBands.js';
import { orderNewestFirst } from '../transform/churn.js';
import { fileRole } from '../../shared/files/fileRoles.js';
import { DEFAULT_MATURITY, loadAntipatternCatalogue } from '../../shared/antipatterns/catalogue.js';
import { dismissalReasons, notDismissed } from '../../main/queries/antipatternDismissals.js';
import { secretFingerprint } from '../../shared/secretFingerprint.js';

/**
 * The history's commits (raw_commit) with their author's human identity
 * (AUTHID-007, epic 46 FR-225): raw_commit.author_id joined to metric_author,
 * `identityId` = metric_author.identity_id for a human, null for a bot or
 * agent. An author record without a metric_author row (Transform has not
 * resolved it) counts as its own human identity.
 *
 * @param {import('better-sqlite3').Database} db
 * @returns {Array<{sha: string, parentShas: string[], committedAt: number, identityId: number|null}>}
 */
export function commitsWithHumanIdentity(db) {
  return db
    .prepare(
      `SELECT c.sha, c.parent_shas, c.committed_at, c.author_id, m.identity_id, m.kind
         FROM raw_commit c LEFT JOIN metric_author m ON m.author_id = c.author_id`,
    )
    .all()
    .map((r) => ({
      sha: r.sha,
      parentShas: r.parent_shas === '' ? [] : r.parent_shas.split(' '),
      committedAt: r.committed_at,
      identityId: r.kind === null || r.kind === undefined ? r.author_id : r.kind === 'human' ? r.identity_id : null,
    }));
}

/**
 * Distinct human identities (commitsWithHumanIdentity) of the commits
 * reachable from `commitSha` inside the snapshot's history window (committed
 * at or after raw_snapshot.history_since; NULL = full history). Bots and
 * agents do not count, so one human with several bots is a solo repo. 0
 * without history. Decides the 'auto' single-owner risks setting (OVHS-006).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {number}
 */
export function historyWindowAuthorCount(db, commitSha) {
  const commits = commitsWithHumanIdentity(db);
  if (commits.length === 0) return 0;
  const since = db.prepare('SELECT history_since FROM raw_snapshot WHERE commit_sha = ?').pluck().get(commitSha) ?? null;
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const authors = new Set();
  for (const sha of orderNewestFirst(commitSha, commits)) {
    const c = bySha.get(sha);
    if (!c || (since !== null && c.committedAt < since)) continue;
    if (c.identityId !== null) authors.add(c.identityId);
  }
  return authors.size;
}

/** A source file for ownership (KRISK-001, FR-220 / FR-227): a test can map to it (has_test not NULL). */
const isSourceFile = (f) => f.hasTest !== null && f.hasTest !== undefined;

/**
 * Function count and lines (end_line − start_line + 1) per complexity band,
 * over the commit's functions with no function or method ancestor
 * (raw_symbol.parent_id walked through any intermediate symbol): a nested
 * function's lines are already inside its parent's (SCORE-001, SCORE-002).
 */
function bandCounts(db, commitSha) {
  // Every symbol of the commit's blobs (a parent is always in its child's blob).
  const symbols = new Map();
  for (const s of db
    .prepare(
      `SELECT DISTINCT s.id AS id, s.parent_id AS parent_id, s.kind AS kind
         FROM raw_symbol s
         JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha
        WHERE t.commit_sha = ?`,
    )
    .all(commitSha)) {
    symbols.set(s.id, s);
  }
  const nested = (id) => {
    const seen = new Set();
    for (let p = symbols.get(id)?.parent_id; p !== null && p !== undefined && !seen.has(p); p = symbols.get(p)?.parent_id) {
      seen.add(p);
      const kind = symbols.get(p)?.kind;
      if (kind === 'function' || kind === 'method') return true;
    }
    return false;
  };
  const rows = db
    .prepare(
      `SELECT DISTINCT f.symbol_id AS symbol_id, m.band AS band, s.start_line AS start_line, s.end_line AS end_line
         FROM raw_function f
         JOIN raw_tree_entry t ON t.blob_sha = f.blob_sha
         JOIN raw_symbol s ON s.id = f.symbol_id
         JOIN metric_function m ON m.symbol_id = f.symbol_id
        WHERE t.commit_sha = ?`,
    )
    .all(commitSha);
  const bands = {};
  for (const r of rows) {
    if (nested(r.symbol_id)) continue;
    const b = (bands[r.band] ??= { functions: 0, lines: 0 });
    b.functions++;
    b.lines += Math.max(1, r.end_line - r.start_line + 1);
  }
  return bands;
}

/** The commit's metric_module rows (module path, loc, cycle id), ordered by path. */
function moduleRows(db, commitSha) {
  return db
    .prepare('SELECT module_path, loc, cycle_id FROM metric_module WHERE commit_sha = ? ORDER BY module_path')
    .all(commitSha)
    .map((r) => ({ modulePath: r.module_path, loc: r.loc, cycleId: r.cycle_id }));
}

/**
 * Hidden-coupling pairs (STRAC-006, FR-238): metric_cochange pairs with
 * has_import_edge = 0 and at least `minCoCommits` shared commits whose two
 * files are both fileRole 'source' (a source file and its test, or a
 * manifest, is no hidden coupling). The role uses metric_file.language, else
 * the path. Strongest first: highest confidence, then most co-commits, then
 * path.
 */
function hiddenCouplingPairs(db, commitSha, minCoCommits = 0) {
  return db
    .prepare(
      `SELECT c.path_a, c.path_b, c.co_commits, c.support, c.confidence,
              fa.language AS language_a, fb.language AS language_b
         FROM metric_cochange c
         LEFT JOIN metric_file fa ON fa.commit_sha = c.commit_sha AND fa.path = c.path_a
         LEFT JOIN metric_file fb ON fb.commit_sha = c.commit_sha AND fb.path = c.path_b
        WHERE c.commit_sha = ? AND c.has_import_edge = 0 AND c.co_commits >= ?
        ORDER BY c.confidence DESC, c.co_commits DESC, c.path_a, c.path_b`,
    )
    .all(commitSha, minCoCommits)
    .filter(
      (p) =>
        fileRole({ path: p.path_a, language: p.language_a ?? undefined }) === 'source' &&
        fileRole({ path: p.path_b, language: p.language_b ?? undefined }) === 'source',
    );
}

/** Number of hidden-coupling pairs (two source files, no import edge). */
function hiddenCouplingCount(db, commitSha) {
  return hiddenCouplingPairs(db, commitSha).length;
}

/**
 * Test-file counts for the Coverage measure (test:source files, untested
 * files; not line coverage). Source files are the files that can have a test
 * (metric_file.has_test not NULL), untested ones have has_test = 0, and test
 * files have is_test = 1.
 */
export function coverageCounts(files) {
  let testFiles = 0;
  let sourceFiles = 0;
  let untestedFiles = 0;
  let sourceLoc = 0;
  for (const f of files) {
    if (f.isTest) testFiles++;
    if (f.hasTest === null || f.hasTest === undefined) continue;
    sourceFiles++;
    sourceLoc += f.loc;
    if (f.hasTest === 0) untestedFiles++;
  }
  return { testFiles, sourceFiles, untestedFiles, sourceLoc };
}

/**
 * Inputs of the quality sub-score for the commit. Duplication is the Code
 * Quality coverage (computeDuplicationCoverage, the function behind
 * getDuplicationCoverage): verified spans once per path over the eligible
 * lines, tests included, current algorithm version only (DUPACC-006).
 */
function qualityInputs({ db, commitSha, files, antipatternCatalogue }) {
  const one = (sql) => db.prepare(sql).get(commitSha);
  const duplication = computeDuplicationCoverage(db, commitSha);
  // Confident dead code only (DEADC-012): possible dynamic use and test_only_use
  // findings are passed on for the detail but are not scored.
  const dead = one(
    `SELECT COALESCE(SUM(possible_dynamic_use = 0 AND reason <> 'test_only_use'), 0) AS confident,
            COALESCE(SUM(possible_dynamic_use <> 0), 0) AS dynamic,
            COALESCE(SUM(reason = 'test_only_use'), 0) AS test_only
     FROM metric_dead_code WHERE commit_sha = ?`,
  );
  // Smells are shown, not scored (XLAP-026); the antipatterns part replaces them.
  const { smells, smellOccurrences } = smellScoreInput(db, commitSha);
  const antipatterns = antipatternScoreInput(db, commitSha, files, antipatternCatalogue ?? bundledCatalogue());
  let todos = 0;
  for (const f of files) todos += f.todoCount ?? 0;
  return {
    ...coverageCounts(files),
    duplication,
    deadCode: dead.confident,
    deadCodePossibleDynamicUse: dead.dynamic,
    deadCodeTestOnlyUse: dead.test_only,
    antipatterns: antipatterns?.pairs ?? null,
    antipatternFindings: antipatterns?.findings ?? 0,
    smells,
    smellOccurrences,
    todos,
  };
}

let catalogue = null;
/** The bundled anti-pattern catalogue (loaded once); an empty one (nothing at default) when it fails to load. */
function bundledCatalogue() {
  if (catalogue === null) {
    try {
      catalogue = loadAntipatternCatalogue();
    } catch {
      catalogue = { rules: [], maturityOf: () => DEFAULT_MATURITY };
    }
  }
  return catalogue;
}

/**
 * The antipatterns input of the quality sub-score (XLAP-026, epic 41 §3.6,
 * FR-212): the distinct (path, rule_id) pairs of the commit's
 * metric_antipattern_finding rows at `default` maturity, high confidence, not
 * suppressed and not dismissed, by their highest severity (epic 40's
 * per-file-rule formula: qualityScore scores SMELL_POINTS once per pair).
 * Dismissals are applied here, as findings are read, through the shared
 * helper notDismissed(). `findings` counts the scored rows, for display.
 *
 * Null when no catalogue rule is at `default` for any of the repo's languages
 * (metric_file.language): nothing was checked, so the part is left out rather
 * than scored 100.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {Array<{language?: string|null}>} files  the commit's metric_file rows
 * @param {{rules: Array<{id: string}>, maturityOf: (ruleId: string, language: string) => string}} [antipatternCatalogue]
 *   default: the bundled catalogue
 * @returns {{pairs: {error: number, warning: number}, findings: number} | null}
 */
export function antipatternScoreInput(db, commitSha, files, antipatternCatalogue = bundledCatalogue()) {
  const languages = [...new Set((files ?? []).map((f) => f.language).filter((l) => typeof l === 'string' && l !== ''))];
  const { rules, maturityOf } = antipatternCatalogue;
  const atDefault = rules.some((r) => languages.some((l) => maturityOf(r.id, l) === 'default'));
  if (!atDefault) return null;
  const scored = `FROM metric_antipattern_finding AS f
     WHERE f.commit_sha = ? AND f.maturity = 'default' AND f.confidence = 'high' AND f.suppressed = 0
       AND ${notDismissed('f')}`;
  const pairs = { error: 0, warning: 0 };
  const rows = db
    .prepare(
      `SELECT top, COUNT(*) AS n FROM (
         SELECT MAX(${SEVERITY_RANK_SQL}) AS top ${scored} GROUP BY f.path, f.rule_id
       ) GROUP BY top`,
    )
    .all(commitSha);
  for (const r of rows) {
    const severity = RANK_SEVERITY[r.top];
    if (severity === 'error' || severity === 'warning') pairs[severity] = r.n;
  }
  const findings = db.prepare(`SELECT COUNT(*) ${scored}`).pluck().get(commitSha);
  return { pairs, findings };
}

/** Rank of a metric_smell.severity for "highest severity" (unknown severities rank 0 and are not scored). */
const SEVERITY_RANK_SQL = "CASE severity WHEN 'error' THEN 3 WHEN 'warning' THEN 2 WHEN 'info' THEN 1 ELSE 0 END";
const RANK_SEVERITY = Object.freeze({ 3: 'error', 2: 'warning', 1: 'info' });

/**
 * The smells input of the quality sub-score (TSAFE-005): `smells` counts the
 * distinct (path, rule_id) pairs of the commit by their highest severity, so
 * qualityScore scores SMELL_POINTS[max severity] once per pair; a file with 40
 * findings of one rule counts as one. `smellOccurrences` counts every
 * metric_smell row by severity, for display only.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{smells: Record<string, number>, smellOccurrences: Record<string, number>}}
 */
export function smellScoreInput(db, commitSha) {
  const smells = {};
  const pairs = db
    .prepare(
      `SELECT top, COUNT(*) AS n FROM (
         SELECT MAX(${SEVERITY_RANK_SQL}) AS top FROM metric_smell WHERE commit_sha = ? GROUP BY path, rule_id
       ) GROUP BY top`,
    )
    .all(commitSha);
  for (const r of pairs) {
    const severity = RANK_SEVERITY[r.top];
    if (severity) smells[severity] = r.n;
  }
  const smellOccurrences = {};
  for (const r of db.prepare('SELECT severity, COUNT(*) AS n FROM metric_smell WHERE commit_sha = ? GROUP BY severity').all(commitSha)) {
    smellOccurrences[r.severity] = r.n;
  }
  return { smells, smellOccurrences };
}

/**
 * The commit's package versions from metric_dependency, one per (ecosystem,
 * package, version): a version listed by several lockfiles is merged (direct
 * if any lockfile has it direct, dev only if every lockfile has it dev,
 * checked if any lockfile row is checked, registry-checked if any lockfile row
 * is registry-checked), with its lockfile paths. The advisory fields come from
 * the first advisory-checked row, the registry fields (latest version, majors
 * behind, deprecation, licence) from the first registry-checked row; they stay
 * NULL when no row is registry-checked (DEPCK-002). Ordered by ecosystem,
 * package, version.
 */
function dependencyRows(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status, latest_version,
              major_behind, is_deprecated, license, license_flag, advisory_count, max_severity
         FROM metric_dependency WHERE commit_sha = ?
        ORDER BY ecosystem, package, version, lockfile_path`,
    )
    .all(commitSha);
  const byKey = new Map();
  for (const r of rows) {
    const key = `${r.ecosystem}\u0000${r.package}\u0000${r.version}`;
    let d = byKey.get(key);
    if (!d) {
      d = {
        ecosystem: r.ecosystem,
        package: r.package,
        version: r.version,
        isDirect: false,
        isDev: true,
        checkStatus: 'not_checked',
        registryStatus: 'not_checked',
        latestVersion: null,
        majorBehind: null,
        isDeprecated: null,
        license: null,
        licenseFlag: null,
        advisoryCount: 0,
        maxSeverity: null,
        lockfiles: [],
      };
      byKey.set(key, d);
    }
    d.lockfiles.push(r.lockfile_path);
    d.isDirect = d.isDirect || r.is_direct === 1;
    d.isDev = d.isDev && r.is_dev === 1;
    if (r.check_status === 'checked' && d.checkStatus !== 'checked') {
      Object.assign(d, { checkStatus: 'checked', advisoryCount: r.advisory_count, maxSeverity: r.max_severity });
    }
    if (r.registry_status === 'checked' && d.registryStatus !== 'checked') {
      Object.assign(d, {
        registryStatus: 'checked',
        latestVersion: r.latest_version,
        majorBehind: r.major_behind,
        isDeprecated: r.is_deprecated === null ? null : r.is_deprecated === 1,
        license: r.license,
        licenseFlag: r.license_flag,
      });
    }
  }
  return [...byKey.values()];
}

/** Secret rule metadata (title, severity class) by rule id. */
const SECRET_RULE_BY_ID = new Map(SECRET_RULES.map((r) => [r.id, r]));

/** 'provider' | 'entropy' for a rule id; unknown rules count as provider keys (the safer reading). */
const secretKind = (ruleId) => (SECRET_RULE_BY_ID.get(ruleId)?.severity === SEVERITY_ENTROPY ? 'entropy' : 'provider');

/**
 * The commit's active secret findings (metric_secret_finding), provider keys
 * first, then by path and line. Masked previews only: the table never holds a
 * value. Findings the user dismissed (QFP-007, FR-255: by secretFingerprint,
 * read through dismissalReasons()) are left out, so the Secrets sub-score and
 * the secret risks cover active findings only; a dismissal counts on the next
 * run of Load reporting.
 */
function secretRows(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT id, path, line, rule_id, masked_preview, first_seen_sha
         FROM metric_secret_finding WHERE commit_sha = ? ORDER BY path, line, id`,
    )
    .all(commitSha);
  const dismissed = rows.length ? dismissalReasons(db) : new Map();
  return rows
    .filter((r) => !dismissed.has(secretFingerprint({ ruleId: r.rule_id, path: r.path, maskedPreview: r.masked_preview })))
    .map((r) => ({
      id: r.id,
      path: r.path,
      line: r.line,
      ruleId: r.rule_id,
      kind: secretKind(r.rule_id),
      maskedPreview: r.masked_preview,
      firstSeenSha: r.first_seen_sha,
    }))
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'provider' ? -1 : 1));
}

/** Sub-score providers, in report order. */
export const SUBSCORE_PROVIDERS = Object.freeze([
  Object.freeze({
    key: 'complexity',
    label: 'Complexity',
    compute: ({ db, commitSha }) => complexityScore(bandCounts(db, commitSha)),
  }),
  Object.freeze({
    key: 'churn_concentration',
    label: 'Churn concentration',
    compute: ({ files }) => churnConcentrationScore(files.filter((f) => f.churnCommits !== null).map((f) => f.churnCommits)),
  }),
  Object.freeze({
    key: 'ownership',
    label: 'Ownership / bus factor',
    // Left out (null) when single-owner risks are not counted for the repo (OVHS-006).
    // Source files with a known bus factor only (AUTHID-007, FR-227); bus factor 0 scores no credit.
    compute: ({ files, ownershipRisks }) =>
      ownershipRisks === false
        ? null
        : ownershipBusFactorScore(
            files
              .filter((f) => isSourceFile(f) && f.busFactor !== null && f.busFactor !== undefined)
              .map((f) => ({ busFactor: f.busFactor, loc: f.loc })),
          ),
  }),
  Object.freeze({
    key: 'structure',
    label: 'Structure',
    compute: ({ db, commitSha }) =>
      structureScore(moduleRows(db, commitSha), { hiddenCouplingPairs: hiddenCouplingCount(db, commitSha) }),
  }),
  Object.freeze({
    key: 'quality',
    label: 'Quality',
    compute: (ctx) => qualityScore(qualityInputs(ctx)),
  }),
  Object.freeze({
    key: 'dependencies',
    label: 'Dependencies',
    compute: ({ db, commitSha }) => dependencyScore(dependencyRows(db, commitSha)),
  }),
  Object.freeze({
    key: 'secrets',
    label: 'Secrets',
    compute: ({ db, commitSha, secretScan }) =>
      secretScan === false ? null : secretScore(secretRows(db, commitSha), { scanned: true }),
  }),
]);

// --- Hotspots (report_hotspot) ----------------------------------------------------------

/**
 * The hotspot provider: `rank(ctx)` returns the report_hotspot rows in rank
 * order (without `rank`, which the stage assigns). Same score and order as
 * the interim Hotspots query (src/main/queries/historyQueries.js): both use
 * `churnComplexityScore` and `compareRankValues`. Only files with known churn
 * and a bus factor are ranked (report_hotspot.churn_commits and bus_factor
 * are NOT NULL), so without history there are no hotspots, and a file that
 * was not blamed (binary, generated, empty, blame failed) is left out.
 * Scope (SCORE-006, epic 50 FR-248): only files of fileRole 'source' with a
 * score above zero; tests, docs, config, data and files with no complexity
 * are not hotspots.
 */
export const HOTSPOT_PROVIDER = Object.freeze({
  id: 'churn_x_complexity',
  rank: ({ files }) =>
    files
      .filter((f) => f.churnCommits !== null && f.busFactor !== null && inHotspotScope(f))
      .map((f) => ({ file: f, score: churnComplexityScore(f) }))
      .filter(({ score }) => score > 0)
      .sort((a, b) => compareRankValues(a.score, b.score, a.file.path, b.file.path))
      .map(({ file: f, score }) => ({
        path: f.path,
        score,
        churnCommits: f.churnCommits,
        complexitySum: f.complexitySum,
        busFactor: f.busFactor,
        topOwnerId: f.topOwnerId,
        reason: hotspotReason(f),
      })),
});

// --- Risks (report_risk) ----------------------------------------------------------------

/** Worst-function cyclomatic complexity at or above which a complexity risk is critical. */
export const COMPLEXITY_CRITICAL = 50;

/** Severity of a file's complexity risk from its most complex function, or null for none. */
export function complexitySeverity(complexityMax) {
  if (!Number.isFinite(complexityMax)) return null;
  if (complexityMax >= COMPLEXITY_CRITICAL) return 'critical';
  if (complexityMax > BAND_CUTOFFS.high) return 'high';
  if (complexityMax > BAND_CUTOFFS.moderate) return 'medium';
  return null;
}

const BAND_LABEL = Object.freeze({ low: 'low', moderate: 'moderate', high: 'high', very_high: 'very high' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Complexity risks: one per file whose most complex function is in the high
 * band or above (metric_file.complexity_max > 10). Score = complexity_max.
 */
function complexityRisks({ files }) {
  const out = [];
  for (const f of files) {
    const severity = complexitySeverity(f.complexityMax);
    if (severity === null) continue;
    const band = BAND_LABEL[bandOf(f.complexityMax)];
    out.push({
      category: 'complexity',
      severity,
      score: f.complexityMax,
      title: `Complex code in ${f.path}`,
      detail:
        `Most complex function has cyclomatic complexity ${f.complexityMax} (${band}); ` +
        `total complexity ${f.complexitySum} across ${plural(f.functionCount, 'function')}.`,
      targetKind: 'file',
      targetRef: f.path,
    });
  }
  return out;
}

/** Top-owner share at or above which a single-owner file counts as fully siloed. */
export const OWNERSHIP_SILOED_SHARE = 0.9;

/** Lines of code from which a single-owner file's risk is raised. */
export const OWNERSHIP_LOC = Object.freeze({ high: 200, critical: 1000 });

/** Hotspot rank up to which a large siloed file's risk is critical (KRISK-003, FR-222); high below. */
export const OWNERSHIP_CRITICAL_HOTSPOT_RANK = 50;

/**
 * Severity of a bus-factor-1 file's ownership risk. Critical needs a siloed
 * share, OWNERSHIP_LOC.critical lines and a report_hotspot rank <=
 * OWNERSHIP_CRITICAL_HOTSPOT_RANK (a file that changes); the same file is
 * high otherwise (`hotspotRank` null / undefined: not a ranked hotspot).
 */
export function ownershipSeverity(topOwnerShare, loc, hotspotRank = null) {
  if (topOwnerShare >= OWNERSHIP_SILOED_SHARE) {
    if (loc >= OWNERSHIP_LOC.critical) {
      return Number.isFinite(hotspotRank) && hotspotRank <= OWNERSHIP_CRITICAL_HOTSPOT_RANK ? 'critical' : 'high';
    }
    if (loc >= OWNERSHIP_LOC.high) return 'high';
    return 'medium';
  }
  return loc >= OWNERSHIP_LOC.critical ? 'medium' : 'low';
}

/**
 * Ownership risks: one per file with bus factor 1 (one author owns at least
 * half its lines, from blame). Score = loc x top owner share (siloed lines).
 * Files without history or blame (bus_factor / top_owner_share NULL) and
 * empty files produce nothing. Only source files qualify (KRISK-001, FR-220):
 * files that can have a test (metric_file.has_test not NULL) and are not test
 * files, so docs, config, data fixtures and tests produce nothing. None when
 * single-owner risks are not counted for the repo (ctx.ownershipRisks ===
 * false, OVHS-006). Severity uses the file's ctx.hotspots rank (KRISK-003).
 *
 * Owners are human identities (AUTHID-007, epic 46 FR-225 / FR-227): the
 * detail names the top owner identity's metric_author.display_name (else its
 * raw_author name). A source file with bus factor 0 (blamed, but no line last
 * written by a human) raises "No human owner for <path>" instead, with the
 * single-owner severity rules at a full (siloed) share; score = loc.
 */
function ownershipRisks({ db, files, hotspots = [], ownershipRisks: counted }) {
  if (counted === false) return [];
  const candidates = files.filter(
    (f) =>
      isSourceFile(f) &&
      !f.isTest &&
      f.churnCommits !== null &&
      f.loc > 0 &&
      (f.busFactor === 0 || (f.busFactor === 1 && f.topOwnerShare !== null)),
  );
  if (candidates.length === 0) return [];
  const nameOf = db.prepare(
    `SELECT COALESCE(m.display_name, a.name) AS name
       FROM raw_author a LEFT JOIN metric_author m ON m.author_id = a.id
      WHERE a.id = ?`,
  );
  const rankOf = new Map(hotspots.map((h) => [h.path, h.rank]));
  return candidates.map((f) => {
    const rank = rankOf.get(f.path) ?? null;
    if (f.busFactor === 0) {
      return {
        category: 'ownership',
        severity: ownershipSeverity(1, f.loc, rank),
        score: f.loc,
        title: `No human owner for ${f.path}`,
        detail:
          `No current line was last written by a human: bots or agents wrote all of them (bus factor 0); ` +
          `${plural(f.loc, 'line')} of code.`,
        targetKind: 'file',
        targetRef: f.path,
      };
    }
    const owner = (f.topOwnerId === null ? null : nameOf.get(f.topOwnerId)?.name) || 'One author';
    const pct = Math.round(f.topOwnerShare * 100);
    return {
      category: 'ownership',
      severity: ownershipSeverity(f.topOwnerShare, f.loc, rank),
      score: f.loc * f.topOwnerShare,
      title: `Single owner for ${f.path}`,
      detail:
        `${owner} wrote ${pct}% of the current lines (bus factor 1, ${plural(f.authorCount ?? 1, 'author')}); ` +
        `${plural(f.loc, 'line')} of code.`,
      targetKind: 'file',
      targetRef: f.path,
    };
  });
}

/** Modules in a cycle from which its risk is high / critical (2 modules: medium). */
export const CYCLE_SIZE = Object.freeze({ high: 3, critical: 5 });

/** Severity of an import cycle's risk from the number of modules in it. */
export function cycleSeverity(moduleCount) {
  if (moduleCount >= CYCLE_SIZE.critical) return 'critical';
  if (moduleCount >= CYCLE_SIZE.high) return 'high';
  return 'medium';
}

/** Modules named in a cycle risk's title; the detail names up to CYCLE_DETAIL_MODULES. */
const CYCLE_TITLE_MODULES = 3;
const CYCLE_DETAIL_MODULES = 10;

function listText(names) {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * Cycle risks (category 'structure'): one per metric_cycle row (a strongly
 * connected component of more than one module). Severity by module count
 * (cycleSeverity); score = module count, then import edges in the cycle.
 * Targets the cycle (target_ref = metric_cycle.cycle_id; its modules are the
 * metric_module rows with that cycle_id).
 */
function cycleRisks({ db, commitSha }) {
  const cycles = db.prepare('SELECT cycle_id, module_count, edge_count FROM metric_cycle WHERE commit_sha = ? ORDER BY cycle_id').all(commitSha);
  if (cycles.length === 0) return [];
  const members = new Map();
  for (const m of moduleRows(db, commitSha)) {
    if (m.cycleId === null) continue;
    if (!members.has(m.cycleId)) members.set(m.cycleId, []);
    members.get(m.cycleId).push(m.modulePath);
  }
  return cycles.map((c) => {
    const modules = members.get(c.cycle_id) ?? [];
    const n = c.module_count;
    const title =
      n === 2 && modules.length === 2
        ? `Import cycle between ${modules[0]} and ${modules[1]}`
        : n <= CYCLE_TITLE_MODULES && modules.length === n
          ? `Import cycle between ${listText(modules)}`
          : `Import cycle across ${n} modules (${modules.slice(0, CYCLE_TITLE_MODULES).join(', ')}, …)`;
    const shown = modules.slice(0, CYCLE_DETAIL_MODULES);
    const more = modules.length > shown.length ? `, and ${modules.length - shown.length} more` : '';
    return {
      category: 'structure',
      severity: cycleSeverity(n),
      score: n + c.edge_count / 1000,
      title,
      detail:
        `${plural(n, 'module')} depend on each other through ${plural(c.edge_count, 'module import')}: ` +
        `${shown.join(', ')}${more}. A change to any of them can ripple through the others.`,
      targetKind: 'cycle',
      targetRef: String(c.cycle_id),
    };
  });
}

/** Most hidden-coupling risks offered per commit (the strongest pairs). */
export const HIDDEN_COUPLING_LIMIT = 5;

/** Fewest shared commits for a hidden-coupling pair to be a risk (STRAC-006). */
export const HIDDEN_COUPLING_MIN_CO_COMMITS = 5;

/** Confidence from which a hidden-coupling pair's risk is medium rather than low. */
export const HIDDEN_COUPLING_MEDIUM_CONFIDENCE = 0.75;

/** Severity of a hidden-coupling pair's risk. */
export function hiddenCouplingSeverity({ confidence }) {
  return confidence >= HIDDEN_COUPLING_MEDIUM_CONFIDENCE ? 'medium' : 'low';
}

/**
 * Hidden-coupling risks (category 'structure'): the HIDDEN_COUPLING_LIMIT
 * strongest metric_cochange pairs with has_import_edge = 0 (files that change
 * together but neither imports the other) between two source files, with at
 * least HIDDEN_COUPLING_MIN_CO_COMMITS shared commits; strongest = highest
 * confidence, then most co-commits, then path. Score = confidence x
 * co-commits. Targets the pair's first file (path_a).
 */
function hiddenCouplingRisks({ db, commitSha }) {
  const pairs = hiddenCouplingPairs(db, commitSha, HIDDEN_COUPLING_MIN_CO_COMMITS).slice(0, HIDDEN_COUPLING_LIMIT);
  return pairs.map((p) => ({
    category: 'structure',
    severity: hiddenCouplingSeverity({ confidence: p.confidence, coCommits: p.co_commits }),
    score: p.confidence * p.co_commits,
    title: `Hidden coupling: ${p.path_a} and ${p.path_b}`,
    detail:
      `Changed together in ${plural(p.co_commits, 'commit')} (confidence ${Math.round(p.confidence * 100)}%, ` +
      `${Math.round(p.support * 1000) / 10}% of commits), but neither file imports the other.`,
    targetKind: 'file',
    targetRef: p.path_a,
  }));
}

/** Shared (verified) tokens from which a duplication group is "large" and gets a quality risk. */
export const LARGE_DUPLICATE_TOKENS = 200;

/** Most duplication risks offered per commit (the most redundant tokens first). */
export const DUPLICATION_RISK_LIMIT = 5;

/** Redundant tokens (shared_tokens x (instances - 1)) from which a duplication risk is medium / high. */
export const DUPLICATION_REDUNDANT_TOKENS = Object.freeze({ medium: 600, high: 1600 });

/** Severity of a large duplication group's risk from its shared tokens and number of copies. */
export function duplicationSeverity(sharedTokens, instanceCount) {
  const redundant = sharedTokens * Math.max(0, instanceCount - 1);
  if (redundant >= DUPLICATION_REDUNDANT_TOKENS.high) return 'high';
  if (redundant >= DUPLICATION_REDUNDANT_TOKENS.medium) return 'medium';
  return 'low';
}

/** Instances listed in a duplication risk's detail. */
const DUPLICATION_DETAIL_INSTANCES = 5;

/**
 * Risk-detail wording per group match kind (src/shared/duplication/contract.js
 * DUPLICATION_DEFINITIONS). Only 'exact' says the copies are equal.
 */
const MATCH_KIND_TEXT = Object.freeze({
  exact: 'An exact copy (equal ordered tokens; comments and layout ignored)',
  structural: 'A structural match (the same token structure with identifiers consistently renamed; not a claim of equal behaviour)',
  changed_literal: 'A match with changed literal values (the same token structure, at least one literal differs)',
  unavailable: 'A verified match whose match type cannot be shown (stored source or evidence is unavailable for some copies)',
});

/**
 * Duplication risks (category 'quality'), by the verified query contract
 * (DUPACC-006). None unless the commit's analysis is current
 * (DUPLICATION_VERSION, complete or incomplete). One per group of that
 * version with shared_tokens >= LARGE_DUPLICATE_TOKENS, the
 * DUPLICATION_RISK_LIMIT ranked as getDuplication ranks them (redundant
 * tokens, then shared tokens, instance count, group id). Score = redundant
 * tokens. The detail names the group's match kind exactly as the Code Quality
 * query derives it (groupMatchKind: weakest stored evidence; unavailable when
 * a copy's stored source is missing) and says when discovery was incomplete.
 * Targets the first instance's file (by path, then token).
 */
function duplicationRisks({ db, commitSha }) {
  const analysis = duplicationAnalysisOf(db, commitSha);
  if (!isCurrentAnalysis(analysis)) return [];
  const clusters = db
    .prepare(
      `SELECT cluster_id, shared_tokens, line_count, instance_count
         FROM metric_duplication_cluster
        WHERE commit_sha = ? AND algorithm_version = ? AND shared_tokens >= ? AND instance_count >= 2
        ORDER BY shared_tokens * (instance_count - 1) DESC, shared_tokens DESC, instance_count DESC, cluster_id
        LIMIT ?`,
    )
    .all(commitSha, DUPLICATION_VERSION, LARGE_DUPLICATE_TOKENS, DUPLICATION_RISK_LIMIT);
  if (clusters.length === 0) return [];
  const instancesOf = db.prepare(
    `SELECT i.path, i.start_line, i.end_line, i.start_token, e.blob_sha AS tree_blob
       FROM metric_duplication_instance i
       LEFT JOIN raw_tree_entry e ON e.commit_sha = i.commit_sha AND e.path = i.path
      WHERE i.commit_sha = ? AND i.cluster_id = ? ORDER BY i.path, i.start_token, i.start_line`,
  );
  const evidenceOf = db.prepare(
    `SELECT anchor_path, member_path, anchor_blob, member_blob, anchor_start, member_start, match_kind
       FROM metric_duplication_evidence WHERE commit_sha = ? AND cluster_id = ? AND algorithm_version = ?`,
  );
  const hasContent = db.prepare('SELECT 1 FROM raw_blob_content WHERE blob_sha = ?').pluck();
  // DUPHL-004: the report's plain-language wording, never the raw reason code.
  const incomplete = analysis.status !== 'complete'
    ? ` Duplicate discovery was incomplete for this analysis, so other copies may be missing. ${duplicationIncompleteText(analysis)}`
    : '';
  const out = [];
  for (const c of clusters) {
    const instances = instancesOf.all(commitSha, c.cluster_id);
    if (instances.length === 0) continue;
    const evidence = evidenceOf.all(commitSha, c.cluster_id, DUPLICATION_VERSION);
    const at = (p, token) => `${p}\u0000${token}`;
    const anchors = new Map(evidence.map((e) => [at(e.anchor_path, e.anchor_start), e.anchor_blob]));
    const members = new Map(evidence.map((e) => [at(e.member_path, e.member_start), e.member_blob]));
    let unmatched = 0;
    let missingSourceCount = 0;
    for (const i of instances) {
      const key = at(i.path, i.start_token);
      const blobSha = members.get(key) ?? anchors.get(key) ?? i.tree_blob ?? null;
      if (!members.has(key) && !anchors.has(key)) unmatched++;
      if (i.tree_blob == null || blobSha == null || hasContent.get(blobSha) === undefined) missingSourceCount++;
    }
    const { kind } = groupMatchKind(evidence.map((e) => e.match_kind), { unmatched, missingSourceCount });
    const files = new Set(instances.map((i) => i.path));
    const redundant = c.shared_tokens * (c.instance_count - 1);
    const shown = instances.slice(0, DUPLICATION_DETAIL_INSTANCES).map((i) => `${i.path}:${i.start_line}-${i.end_line}`);
    const more = instances.length > shown.length ? `, and ${instances.length - shown.length} more` : '';
    out.push({
      category: 'quality',
      severity: duplicationSeverity(c.shared_tokens, c.instance_count),
      score: redundant,
      title: `${c.shared_tokens} duplicated tokens in ${instances[0].path}` + (files.size > 1 ? ` and ${plural(files.size - 1, 'other file')}` : ''),
      detail:
        `${MATCH_KIND_TEXT[kind]} of ${plural(c.shared_tokens, 'token')} appears in ${c.instance_count} places ` +
        `(${plural(redundant, 'redundant token')}): ${shown.join(', ')}${more}. A fix in one copy is easy to miss in the others.${incomplete}`,
      targetKind: 'file',
      targetRef: instances[0].path,
    });
  }
  return out;
}

/** Hotspot ranks considered for untested-hotspot risks (the top of report_hotspot). */
export const UNTESTED_HOTSPOT_TOP = 10;

/** Rank up to which an untested hotspot's risk is critical (high below; KRISK-003, FR-222). */
export const UNTESTED_HOTSPOT_CRITICAL_RANK = 3;

/**
 * Untested-hotspot risks (category 'quality'): one per report_hotspot file in
 * the top UNTESTED_HOTSPOT_TOP ranks whose metric_file.has_test = 0 (no test
 * maps to it by name or import). Critical in the top
 * UNTESTED_HOTSPOT_CRITICAL_RANK, else high. Score = hotspot score.
 */
function untestedHotspotRisks({ files, hotspots = [] }) {
  if (hotspots.length === 0) return [];
  const hasTest = new Map(files.map((f) => [f.path, f.hasTest]));
  const out = [];
  for (const h of hotspots) {
    if (h.rank > UNTESTED_HOTSPOT_TOP) break;
    if (hasTest.get(h.path) !== 0) continue;
    out.push({
      category: 'quality',
      severity: h.rank <= UNTESTED_HOTSPOT_CRITICAL_RANK ? 'critical' : 'high',
      score: h.score,
      title: `Untested hotspot: ${h.path}`,
      detail:
        `Ranked #${h.rank} of ${hotspots.length} hotspots (${plural(h.churnCommits, 'commit')}, total complexity ${h.complexitySum}), ` +
        'but no test file maps to it by name or imports it.',
      targetKind: 'file',
      targetRef: h.path,
    });
  }
  return out;
}

// --- Dependency risks (category 'dependency', DEPHL-007) ------------------------------

/** Advisory severities (metric_dependency.max_severity) that raise a dependency risk. */
export const DEPENDENCY_RISK_SEVERITIES = Object.freeze(['critical', 'high']);

/** Advisories named in a vulnerable-dependency risk's detail. */
const ADVISORY_DETAIL_LIMIT = 3;

/** Lockfile paths named in a dependency risk's detail. */
const LOCKFILE_DETAIL_LIMIT = 3;

/** Most licence-flag risks offered per commit (copyleft first, then unknown, then none; direct first). */
export const LICENSE_RISK_LIMIT = 5;

/** Licence-flag risk score per flag (higher = worse); direct dependencies add 0.5. */
const LICENSE_RISK_SCORE = Object.freeze({ copyleft: 3, unknown: 2, none: 1 });

const LICENSE_TITLE = Object.freeze({ copyleft: 'Copyleft licence', unknown: 'Unknown licence', none: 'No licence' });

const ADVISORY_RANK = Object.freeze({ critical: 4, high: 3, moderate: 2, medium: 2, low: 1 });

const packageRef = (d) => `${d.package}@${d.version}`;
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function dependencyKind(d) {
  return `${d.isDirect ? 'direct' : 'transitive'} ${d.isDev ? 'dev ' : ''}dependency`;
}

function lockfileText(d) {
  const shown = d.lockfiles.slice(0, LOCKFILE_DETAIL_LIMIT).join(', ');
  const more = d.lockfiles.length > LOCKFILE_DETAIL_LIMIT ? ` and ${d.lockfiles.length - LOCKFILE_DETAIL_LIMIT} more` : '';
  return `${shown}${more}`;
}

const latestText = (d) => (d.latestVersion && d.latestVersion !== d.version ? ` Latest version is ${d.latestVersion}.` : '');

/**
 * Vulnerable-dependency risks: one per checked package version whose worst
 * advisory is critical or high. Severity = that advisory severity; score =
 * advisory count (+0.5 when direct). The detail names up to
 * ADVISORY_DETAIL_LIMIT advisories, worst first.
 */
function dependencyAdvisoryRisks({ db, commitSha }) {
  const deps = dependencyRows(db, commitSha).filter(
    (d) => d.checkStatus === 'checked' && DEPENDENCY_RISK_SEVERITIES.includes(d.maxSeverity),
  );
  if (deps.length === 0) return [];
  const advisoriesOf = db.prepare(
    `SELECT a.id AS id, a.severity AS severity, a.summary AS summary
       FROM metric_dependency_advisory m JOIN raw_advisory a ON a.id = m.advisory_id
      WHERE m.commit_sha = ? AND m.ecosystem = ? AND m.package = ? AND m.version = ?
      ORDER BY a.id`,
  );
  return deps.map((d) => {
    const advisories = advisoriesOf
      .all(commitSha, d.ecosystem, d.package, d.version)
      .sort((a, b) => (ADVISORY_RANK[b.severity] ?? 0) - (ADVISORY_RANK[a.severity] ?? 0));
    const count = Math.max(d.advisoryCount ?? 0, advisories.length);
    const shown = advisories
      .slice(0, ADVISORY_DETAIL_LIMIT)
      .map((a) => `${a.id}${a.severity ? ` (${a.severity})` : ''}${a.summary ? `: ${a.summary}` : ''}`);
    const more = advisories.length > shown.length ? `; and ${advisories.length - shown.length} more` : '';
    return {
      category: 'dependency',
      severity: d.maxSeverity,
      score: count + (d.isDirect ? 0.5 : 0),
      title: `Vulnerable dependency: ${packageRef(d)}`,
      detail:
        `${count} known ${count === 1 ? 'advisory' : 'advisories'} (worst ${d.maxSeverity}) for this ${d.ecosystem} ` +
        `${dependencyKind(d)} in ${lockfileText(d)}` +
        (shown.length ? `: ${shown.join('; ')}${more}.` : '.') +
        latestText(d),
      targetKind: 'package',
      targetRef: packageRef(d),
    };
  });
}

/**
 * Deprecated-dependency risks: one per checked direct dependency the registry
 * marks deprecated (transitive ones only lower the sub-score). Medium, or low
 * for a dev-only dependency. Score 1.
 */
function dependencyDeprecatedRisks({ db, commitSha }) {
  return dependencyRows(db, commitSha)
    .filter((d) => d.checkStatus === 'checked' && d.registryStatus === 'checked' && d.isDirect && d.isDeprecated === true)
    .map((d) => ({
      category: 'dependency',
      severity: d.isDev ? 'low' : 'medium',
      score: 1,
      title: `Deprecated dependency: ${packageRef(d)}`,
      detail: `The ${d.ecosystem} registry marks ${d.package} ${d.version} as deprecated; it is a ${dependencyKind(d)} in ${lockfileText(d)}.${latestText(d)}`,
      targetKind: 'package',
      targetRef: packageRef(d),
    }));
}

/**
 * Licence-flag risks: checked package versions whose license_flag is
 * copyleft, unknown or none (src/worker/deps/licenses.js), the
 * LICENSE_RISK_LIMIT worst (copyleft, then unknown, then none; direct first;
 * then by package). Medium for a copyleft non-dev dependency, else low.
 */
function dependencyLicenseRisks({ db, commitSha }) {
  return dependencyRows(db, commitSha)
    .filter((d) => d.checkStatus === 'checked' && d.registryStatus === 'checked' && d.licenseFlag in LICENSE_RISK_SCORE)
    .map((d) => ({ d, score: LICENSE_RISK_SCORE[d.licenseFlag] + (d.isDirect ? 0.5 : 0) }))
    .sort((a, b) => b.score - a.score || byText(packageRef(a.d), packageRef(b.d)))
    .slice(0, LICENSE_RISK_LIMIT)
    .map(({ d, score }) => ({
      category: 'dependency',
      severity: d.licenseFlag === 'copyleft' && !d.isDev ? 'medium' : 'low',
      score,
      title: `${LICENSE_TITLE[d.licenseFlag]}: ${packageRef(d)}`,
      detail:
        (d.licenseFlag === 'none'
          ? `${d.package} ${d.version} declares no licence`
          : `${d.package} ${d.version} is licensed ${d.license ?? 'under an unrecognised licence'}` +
            (d.licenseFlag === 'copyleft' ? ' (copyleft: obligations may apply when you distribute it)' : ' (not a recognised licence)')) +
        `; it is a ${dependencyKind(d)} in ${lockfileText(d)}.`,
      targetKind: 'package',
      targetRef: packageRef(d),
    }));
}

// --- Secret risks (category 'secret', SECRT-004) --------------------------------------

/** Most secret risks offered per commit (provider keys first), so other risks still make the list. */
export const SECRET_RISK_LIMIT = 5;

/**
 * Score base for secret risks: above any other provider's score, so a
 * committed secret ranks first within its severity (critical / high).
 */
const SECRET_RISK_SCORE = 1000;

/**
 * Secret risks: one per finding in metric_secret_finding, up to
 * SECRET_RISK_LIMIT (provider keys first, then by path and line). Critical
 * for a provider-key rule, high (the WARNING level) for an entropy-only hit.
 * Title and detail name the rule, path:line, the masked preview and the
 * first-seen commit; never the value (NFR-015). None when the scan was off.
 */
function secretRisks({ db, commitSha, secretScan }) {
  if (secretScan === false) return [];
  const rows = secretRows(db, commitSha);
  const shown = rows.slice(0, SECRET_RISK_LIMIT);
  const more = rows.length - shown.length;
  return shown.map((f, i) => {
    const rule = SECRET_RULE_BY_ID.get(f.ruleId);
    const where = `${f.path}:${f.line}`;
    const provider = f.kind === 'provider';
    return {
      category: 'secret',
      severity: provider ? 'critical' : 'high',
      score: SECRET_RISK_SCORE - i,
      title: provider ? `Committed ${rule?.title ?? f.ruleId}: ${where}` : `Possible secret (high entropy): ${where}`,
      detail:
        (provider
          ? `Secret rule ${f.ruleId} (${rule?.title ?? 'provider key'}) matched a committed value at ${where}.`
          : `Secret rule ${f.ruleId} matched a high-entropy value next to a secret-like name at ${where}.`) +
        ` Masked preview ${f.maskedPreview}.` +
        (f.firstSeenSha ? ` First seen in commit ${f.firstSeenSha.slice(0, 7)}.` : '') +
        ` Rotate it and remove it from the repository${provider ? '' : ' if it is a real credential'}.` +
        (more > 0 ? ` ${rows.length} secret findings in all; see the Secrets tab.` : ''),
      targetKind: 'secret',
      targetRef: String(f.id),
    };
  });
}

// --- Security risks (category 'security', SECF-009, epic 29) --------------------------

/** Most security risks offered per commit, so other risks still make the list. */
export const SECURITY_RISK_LIMIT = 5;

/**
 * Score base for security risks: below secrets (SECRET_RISK_SCORE, a committed
 * secret ranks first within its severity) and above the other providers.
 */
const SECURITY_RISK_SCORE = 500;

let securityRuleTitles = null;

/** Rule title by rule id from the bundled catalogue (loaded once). */
function securityRuleTitle(ruleId) {
  securityRuleTitles ??= new Map(loadCatalogues().catalogues.flatMap((c) => c.rules.map((r) => [r.id, r.title])));
  return securityRuleTitles.get(ruleId) ?? null;
}

function cweText(json) {
  try {
    const list = JSON.parse(json);
    return Array.isArray(list) ? list.filter((c) => typeof c === 'string').join(', ') : '';
  } catch {
    return '';
  }
}

/**
 * Security risks: the SECURITY_RISK_LIMIT top high-confidence, unsuppressed
 * rows of metric_security_finding, most severe first, then most production
 * entry points reached, then path and line. Severity = the rule's severity.
 * Targets the finding's lines (target_kind 'security_finding', target_ref
 * `path:start-end`, src/shared/report/securityRef.js). Title and detail name
 * the rule, CWE, location and evidence only, never source text (NFR-057).
 */
function securityRisks({ db, commitSha }) {
  const rows = db
    .prepare(
      `SELECT path, start_line, end_line, rule_id, cwe, owasp, severity, entry_points_reached, reach
         FROM metric_security_finding
        WHERE commit_sha = ? AND confidence = 'high' AND suppressed = 0
        ORDER BY CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END,
                 entry_points_reached DESC, path, start_line, rule_id
        LIMIT ?`,
    )
    .all(commitSha, SECURITY_RISK_LIMIT);
  return rows.map((f, i) => {
    const where = `${f.path}:${f.start_line}`;
    const title = securityRuleTitle(f.rule_id) ?? f.rule_id;
    const tags = [cweText(f.cwe), f.owasp ? `OWASP ${f.owasp}` : ''].filter(Boolean).join(', ');
    const lines = f.end_line !== f.start_line ? `${where}-${f.end_line}` : where;
    const reach =
      f.entry_points_reached > 0
        ? `reached from ${plural(f.entry_points_reached, 'production entry point')}`
        : f.reach === 'import'
          ? 'reached at file level only (import), no entry point call path'
          : 'no entry point reaches it';
    return {
      category: 'security',
      severity: SEVERITY_SET.has(f.severity) ? f.severity : 'medium',
      score: SECURITY_RISK_SCORE - i,
      title: `${title}: ${where}`,
      detail: `Security rule ${f.rule_id}${tags ? ` (${tags})` : ''} matched at ${lines} with high confidence; ${reach}.`,
      targetKind: 'security_finding',
      targetRef: formatSecurityRef({ path: f.path, startLine: f.start_line, endLine: f.end_line }),
    };
  });
}

const SEVERITY_SET = new Set(['critical', 'high', 'medium', 'low']);

/** Risk providers. */
export const RISK_PROVIDERS = Object.freeze([
  Object.freeze({ id: 'complexity', collect: complexityRisks }),
  Object.freeze({ id: 'ownership', collect: ownershipRisks }),
  Object.freeze({ id: 'cycle', collect: cycleRisks }),
  Object.freeze({ id: 'hidden_coupling', collect: hiddenCouplingRisks }),
  Object.freeze({ id: 'duplication', collect: duplicationRisks }),
  Object.freeze({ id: 'untested_hotspot', collect: untestedHotspotRisks }),
  Object.freeze({ id: 'dependency_advisory', collect: dependencyAdvisoryRisks }),
  Object.freeze({ id: 'dependency_deprecated', collect: dependencyDeprecatedRisks }),
  Object.freeze({ id: 'dependency_license', collect: dependencyLicenseRisks }),
  Object.freeze({ id: 'secret', collect: secretRisks }),
  Object.freeze({ id: 'security', collect: securityRisks }),
]);
