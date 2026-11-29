// The health-score formula (FR-030, Architecture §6). PROVISIONAL: the final
// weights and sub-score set are a deferred product decision. This module is
// the only place that holds weights, so changing the formula means editing
// this file, bumping WEIGHTS_VERSION and re-running only the Load reporting
// stage (src/worker/stages/loadReporting.js) on the existing metric_* rows.
//
// Every sub-score is 0..100, higher is healthier, and comes with a JSON
// `detail` of the inputs behind it (stored in report_subscore.detail). A
// formula returns null when it has no inputs ("Not analysed"): that sub-score
// is not written and is left out of the health score, and the weights of the
// sub-scores that remain are renormalised to sum to 1. A sub-score with
// weight 0 is information only (SCORE-003): it is computed and stored
// (report_subscore.weight 0) but left out of the health score.
//
// Provisional sub-scores (provisional-11; equal weights, churn concentration
// information only):
//   complexity           lines of code by function band (metric_function.band),
//                        over functions with no function or method ancestor:
//                        low and moderate lines count fully, high half, very
//                        high nothing (provisional-10, SCORE-002; before, each
//                        function counted once whatever its length);
//   churn_concentration  how much of the churn (metric_file.churn_commits)
//                        the busiest 10% of files hold, above an even spread:
//                        an even spread is 100, all churn in the top files 0.
//                        Weight 0, information only (provisional-11,
//                        SCORE-003): concentrated change is the normal shape
//                        of a repository and what hotspots are built on, so
//                        it says how focused the hotspot list is, not how
//                        healthy the code is;
//   ownership            bus factor per file (metric_file.bus_factor) against
//                        a target of 3, weighted by lines of code;
//   structure            share of the code (metric_module.loc) outside import
//                        cycles (metric_module.cycle_id): no cycles is 100,
//                        every module in a cycle 0 (MODST-005, FR-041);
//   quality              weighted mean of five parts (QUALITY_PARTS), each
//                        100 without findings and 0 at its QUALITY_LIMITS
//                        rate: duplication (the Code Quality duplicated-line
//                        share: verified instance lines once per path over
//                        the eligible lines, tests included; DUPACC-006),
//                        dead code, anti-patterns (each distinct (path,
//                        rule_id) pair of `default`, high-confidence,
//                        unsuppressed, undismissed findings once,
//                        SMELL_POINTS of its highest severity, per source
//                        file; XLAP-026), TODOs per source file, and tests (share of
//                        source files with a test). Exports without a doc
//                        comment do not count (DUPACC-008). Without a current
//                        verified duplication analysis (legacy or unavailable)
//                        the duplication part is not analysed: it is left out
//                        and the other parts' weights are renormalised, so a
//                        missing analysis never counts as "no duplication".
//                        Likewise the antipatterns part is null when no rule
//                        × language for the repo's languages is at
//                        `default`: nothing was checked, so it is never 100.
//                        Null without source files (CQUAL-006, FR-048).
//
// provisional-6 (DUPACC-006) replaced provisional-5's duplication rate
// (line_count × (instances − 1) of every stored cluster, legacy or not, per
// source line) with the verified coverage share above. Trends across the two
// are not comparable (src/main/queries/trendQueries.js).
//
// provisional-7 (TSAFE-005) scores smells once per file and rule:
//   smells part = 100 × (1 − rate / QUALITY_LIMITS.smells), where
//   rate = Σ over distinct (path, rule_id) of SMELL_POINTS[max severity]
//          / source files.
// provisional-6 summed SMELL_POINTS over every occurrence, so one common rule
// (40 `rust/unwrap` calls in one file) saturated the part. metric_smell still
// holds one row per occurrence; the occurrence counts go into
// detail.smell_occurrences for display and are not scored.
//
// provisional-8 (XLAP-026, epic 41 §3.6, FR-212) replaces the smells part with
// the antipatterns part (same weight 0.15, same per-file-rule formula and
// limit, renamed QUALITY_LIMITS.antipatterns):
//   antipatterns part = 100 × (1 − rate / QUALITY_LIMITS.antipatterns), where
//   rate = Σ over distinct (path, rule_id) of SMELL_POINTS[max severity]
//          / source files,
// over metric_antipattern_finding rows at `default` maturity, high
// confidence, not suppressed and not dismissed (read through notDismissed(),
// src/main/queries/antipatternDismissals.js). Smells are no longer scored:
// their counts stay in the detail (smell_counting 'not_scored') for the Type
// Safety tab.
//   dependencies         mean credit per checked package version
//                        (metric_dependency, check_status = 'checked'), direct
//                        dependencies weighted DEPENDENCY_DIRECT_WEIGHT,
//                        transitive 1. A package's credit is the product of
//                        ADVISORY_CREDIT[max_severity] (no advisory: 1),
//                        DEPRECATED_CREDIT when deprecated,
//                        LICENSE_CREDIT[license_flag] and MAJOR_BEHIND_CREDIT
//                        when at least one major version behind; the last
//                        three only for registry-checked rows
//                        (registry_status = 'checked'), so a package the
//                        registry did not answer for gets its advisory credit
//                        only (provisional-9, DEPCK-002). Null when no
//                        package was checked (no lockfiles, or lookups off /
//                        offline: every package not_checked), so an unchecked
//                        repo shows "Not analysed", never a perfect score
//                        (DEPHL-007, FR-055).
//   secrets              committed secrets at the commit
//                        (metric_secret_finding): 100 with no finding, times
//                        SECRET_PROVIDER_CREDIT per provider-key finding and
//                        SECRET_ENTROPY_CREDIT per entropy-only hit (one
//                        provider key halves it). Null when the secret scan
//                        was off for the run, so a repo that was not scanned
//                        shows "Not analysed", never a perfect score
//                        (SECRT-004, FR-060).
// Pure: no I/O.

/** Id of the scoring formula, stored in report_snapshot.weights_version. Bump it when the formula changes. */
export const WEIGHTS_VERSION = 'provisional-11';

/**
 * Weight per sub-score key (report_subscore.score_key). Relative; renormalised
 * over the sub-scores present. 0 = information only: stored, not scored.
 */
export const WEIGHTS = Object.freeze({
  complexity: 1,
  churn_concentration: 0,
  ownership: 1,
  structure: 1,
  quality: 1,
  dependencies: 1,
  secrets: 1,
});

/** Secret sub-score: credit factor per provider-key finding (secretRules severity 'provider'). */
export const SECRET_PROVIDER_CREDIT = 0.5;

/** Secret sub-score: credit factor per entropy-only finding (secretRules severity 'entropy'). */
export const SECRET_ENTROPY_CREDIT = 0.85;

/** Dependency sub-score: credit of a package version by its worst advisory severity (metric_dependency.max_severity). */
export const ADVISORY_CREDIT = Object.freeze({ critical: 0, high: 0.25, moderate: 0.6, medium: 0.6, low: 0.85 });

/** Dependency sub-score: credit factor for a deprecated package version. */
export const DEPRECATED_CREDIT = 0.5;

/** Dependency sub-score: credit factor per licence flag (metric_dependency.license_flag; NULL = 1). */
export const LICENSE_CREDIT = Object.freeze({ ok: 1, copyleft: 0.75, unknown: 0.9, none: 0.9 });

/** Dependency sub-score: credit factor for a package at least one major version behind its latest. */
export const MAJOR_BEHIND_CREDIT = 0.9;

/** Dependency sub-score: weight of a direct dependency relative to a transitive one (1). */
export const DEPENDENCY_DIRECT_WEIGHT = 2;

/** Share of each part in the quality sub-score (sums to 1). */
export const QUALITY_PARTS = Object.freeze({ duplication: 0.25, dead_code: 0.15, antipatterns: 0.15, docs_todo: 0.15, tests: 0.3 });

/**
 * Rate at which a quality part reaches 0: the share of eligible lines inside
 * verified duplicates (every copy counts, so 0.4 is about 0.2 redundant lines
 * per line for pairs, provisional-5's limit), dead-code findings per source
 * file, anti-pattern points (one per distinct file and rule) per source file,
 * TODOs per source file.
 */
export const QUALITY_LIMITS = Object.freeze({ duplication: 0.4, dead_code: 0.5, antipatterns: 2, docs_todo: 3 });

/**
 * Points per distinct (path, rule_id) pair by its highest severity (epic 40's
 * per-file-rule values): scores the antipatterns part of the quality
 * sub-score (metric_antipattern_finding.severity, warning | error); smell
 * pairs are shown with them but not scored.
 */
export const SMELL_POINTS = Object.freeze({ error: 3, warning: 1, info: 0.25 });

/** The smell counting rule (TSAFE-005), as reports and the AI context state it. */
export const SMELL_COUNTING_RULE =
  'Smells are not scored: the quality score counts anti-patterns instead, each rule once per file, at its highest severity; the finding counts show every occurrence.';

/** Share of files counted as "the busiest" for churn concentration. */
export const CHURN_TOP_SHARE = 0.1;

/** Bus factor at which a file counts as fully healthy for the ownership sub-score. */
export const BUS_FACTOR_TARGET = 3;

/** Credit per complexity band (metric_function.band), 0..1. */
export const BAND_CREDIT = Object.freeze({ low: 1, moderate: 1, high: 0.5, very_high: 0 });

const round1 = (x) => Math.round(x * 10) / 10;
const round3 = (x) => Math.round(x * 1000) / 1000;
const clamp100 = (x) => Math.min(100, Math.max(0, x));

/**
 * Complexity sub-score weighted by function length (provisional-10,
 * SCORE-002): 100 × Σ(BAND_CREDIT[band] × lines) / Σ lines, so it answers
 * "how much of the code lives in complex functions". The caller passes the
 * functions with no function or method ancestor (SCORE-001), each function's
 * lines being end_line − start_line + 1.
 *
 * @param {{low?: {functions: number, lines: number}, moderate?: {functions: number, lines: number},
 *          high?: {functions: number, lines: number}, very_high?: {functions: number, lines: number}}} bands
 * @returns {{score: number, detail: object} | null}  null when there are no functions
 */
export function complexityScore(bands) {
  const counts = {};
  const linesByBand = {};
  for (const band of Object.keys(BAND_CREDIT)) {
    counts[band] = count(bands?.[band]?.functions);
    linesByBand[band] = count(bands?.[band]?.lines);
  }
  const functions = Object.values(counts).reduce((n, v) => n + v, 0);
  const lines = Object.values(linesByBand).reduce((n, v) => n + v, 0);
  if (functions === 0 || lines === 0) return null;
  let credit = 0;
  for (const [band, l] of Object.entries(linesByBand)) credit += BAND_CREDIT[band] * l;
  return {
    score: round1(clamp100((100 * credit) / lines)),
    detail: { functions, ...counts, lines, lines_by_band: linesByBand, band_credit: { ...BAND_CREDIT } },
  };
}

/**
 * Churn concentration sub-score from churn (commits) per file.
 *
 * @param {number[]} churnPerFile  metric_file.churn_commits of every file with history
 * @returns {{score: number, detail: object} | null}  null when no file has churn data
 */
export function churnConcentrationScore(churnPerFile) {
  const values = (churnPerFile ?? []).filter((v) => Number.isFinite(v) && v >= 0);
  if (values.length === 0) return null;
  const files = values.length;
  const total = values.reduce((n, v) => n + v, 0);
  const top = Math.max(1, Math.ceil(files * CHURN_TOP_SHARE));
  const sorted = [...values].sort((a, b) => b - a);
  const topChurn = sorted.slice(0, top).reduce((n, v) => n + v, 0);
  const baseline = top / files;
  const topShare = total === 0 ? baseline : topChurn / total;
  const score = baseline >= 1 ? 100 : clamp100(100 * (1 - (topShare - baseline) / (1 - baseline)));
  return {
    score: round1(score),
    detail: {
      files,
      total_churn_commits: total,
      top_files: top,
      top_churn_commits: topChurn,
      top_share: round3(topShare),
      even_share: round3(baseline),
    },
  };
}

/**
 * Ownership / bus factor sub-score, weighted by lines of code (a file with 0
 * loc still counts as 1 line). A file with bus factor 0 (no human owner, epic
 * 46 FR-225) gets no credit. The detail always lists the "0" bucket.
 *
 * @param {Array<{busFactor: number, loc: number}>} files  every source file with a bus factor
 * @returns {{score: number, detail: object} | null}  null when no file has a bus factor
 */
export function ownershipBusFactorScore(files) {
  const rows = (files ?? []).filter((f) => Number.isFinite(f?.busFactor));
  if (rows.length === 0) return null;
  let weight = 0;
  let credit = 0;
  let loc = 0;
  const byBusFactor = { 0: 0, 1: 0, 2: 0, [`${BUS_FACTOR_TARGET}+`]: 0 };
  for (const f of rows) {
    const w = Math.max(1, f.loc ?? 0);
    const bf = Math.max(0, f.busFactor);
    weight += w;
    loc += f.loc ?? 0;
    credit += w * (Math.min(bf, BUS_FACTOR_TARGET) / BUS_FACTOR_TARGET);
    const bucket = bf >= BUS_FACTOR_TARGET ? `${BUS_FACTOR_TARGET}+` : String(bf);
    byBusFactor[bucket] = (byBusFactor[bucket] ?? 0) + 1;
  }
  return {
    score: round1(clamp100((100 * credit) / weight)),
    detail: { files: rows.length, loc, bus_factor_target: BUS_FACTOR_TARGET, files_by_bus_factor: byBusFactor },
  };
}

/**
 * Structure sub-score: the share of the code outside import cycles, weighted
 * by lines of code (a module with 0 loc still counts as 1 line). Module loc is
 * code loc: source and test files only (metric_module, epic 48 FR-236).
 *
 * @param {Array<{loc: number, cycleId: number|null}>} modules  the commit's metric_module rows
 * @param {{hiddenCouplingPairs?: number}} [extra]  counts carried into `detail` only
 * @returns {{score: number, detail: object} | null}  null when there are no modules
 */
export function structureScore(modules, extra = {}) {
  const rows = (modules ?? []).filter((m) => m && typeof m === 'object');
  if (rows.length === 0) return null;
  let weight = 0;
  let cyclic = 0;
  let loc = 0;
  let locInCycles = 0;
  let inCycles = 0;
  const cycleSizes = new Map();
  for (const m of rows) {
    const w = Math.max(1, m.loc ?? 0);
    weight += w;
    loc += m.loc ?? 0;
    if (m.cycleId === null || m.cycleId === undefined) continue;
    cyclic += w;
    locInCycles += m.loc ?? 0;
    inCycles++;
    cycleSizes.set(m.cycleId, (cycleSizes.get(m.cycleId) ?? 0) + 1);
  }
  return {
    score: round1(clamp100(100 * (1 - cyclic / weight))),
    detail: {
      modules: rows.length,
      loc,
      modules_in_cycles: inCycles,
      loc_in_cycles: locInCycles,
      cycles: cycleSizes.size,
      largest_cycle: Math.max(0, ...cycleSizes.values()),
      hidden_coupling_pairs: extra.hiddenCouplingPairs ?? 0,
    },
  };
}

const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);

/**
 * Quality sub-score from the commit's quality signals. "Source files" are the
 * files that can have a test (metric_file.has_test not NULL).
 *
 * The duplication part comes only from `input.duplication`, the Code
 * Quality coverage (src/shared/duplication/coverage.js): available, status,
 * algorithmVersion, reason, duplicatedLines and totalLines (the eligible
 * lines; tests included). Without an available analysis the part is null,
 * left out, and the other parts' weights are renormalised; a bare line
 * count is never taken as duplication evidence.
 *
 * `detail.duplication` records the methodology the score used: status
 * ('complete' | 'incomplete' | 'unavailable'), algorithm_version (null when
 * unavailable), reason, duplicated_lines, eligible_lines, share and
 * includes_tests. Trend queries compare it across snapshots. An incomplete
 * analysis also carries lower_bound: true (DUPHL-004): the duplicated-line
 * share is at least the stored figure. The score uses the figure as it is.
 *
 * @param {{sourceFiles: number, untestedFiles: number, testFiles?: number, sourceLoc?: number,
 *          duplication?: {available: boolean, status?: string|null, algorithmVersion?: string|null, reason?: string|null,
 *                         duplicatedLines?: number, totalLines?: number, includesTests?: boolean},
 *          deadCode?: number, antipatterns?: {error?: number, warning?: number}|null, antipatternFindings?: number,
 *          smells?: {error?: number, warning?: number, info?: number},
 *          smellOccurrences?: {error?: number, warning?: number, info?: number},
 *          todos?: number, deadCodePossibleDynamicUse?: number, deadCodeTestOnlyUse?: number}} input
 *        antipatterns: distinct (path, rule_id) pairs of the scored findings by
 *          their highest severity (XLAP-026); the part scores SMELL_POINTS per
 *          pair. null or absent = no rule × language for the repo's languages
 *          is at `default`: the part is left out and the other parts' weights
 *          are renormalised. antipatternFindings: the scored finding rows, for
 *          display only.
 *        smells / smellOccurrences: distinct (path, rule_id) pairs and every
 *          metric_smell row by severity, for display only (never scored).
 *        deadCode: confident dead-code findings only (DEADC-012). The uncertain
 *          counts (possible dynamic use, test_only_use) go into the detail and
 *          are never scored.
 * @returns {{score: number, detail: object} | null}  null when there are no source files
 */
export function qualityScore(input) {
  const sourceFiles = count(input?.sourceFiles);
  if (sourceFiles === 0) return null;
  const untestedFiles = Math.min(sourceFiles, count(input.untestedFiles));
  const sourceLoc = count(input.sourceLoc);
  const duplication = duplicationInput(input.duplication);
  const deadCode = count(input.deadCode);
  const bySeverity = (v) => ({ error: count(v?.error), warning: count(v?.warning), info: count(v?.info) });
  const smells = bySeverity(input.smells);
  const smellOccurrences = bySeverity(input.smellOccurrences);
  const todos = count(input.todos);
  const scored = input.antipatterns !== null && typeof input.antipatterns === 'object';
  const antipatterns = scored ? { error: count(input.antipatterns.error), warning: count(input.antipatterns.warning) } : null;
  const antipatternPoints = scored ? antipatterns.error * SMELL_POINTS.error + antipatterns.warning * SMELL_POINTS.warning : 0;

  const partOf = (rate, limit) => round1(clamp100(100 * (1 - rate / limit)));
  const parts = {
    duplication:
      duplication.share === null
        ? null
        : partOf(duplication.duplicated_lines / Math.max(1, duplication.eligible_lines), QUALITY_LIMITS.duplication),
    dead_code: partOf(deadCode / sourceFiles, QUALITY_LIMITS.dead_code),
    antipatterns: scored ? partOf(antipatternPoints / sourceFiles, QUALITY_LIMITS.antipatterns) : null,
    docs_todo: partOf(todos / sourceFiles, QUALITY_LIMITS.docs_todo),
    tests: round1(100 * (1 - untestedFiles / sourceFiles)),
  };
  const present = Object.entries(QUALITY_PARTS).filter(([k]) => parts[k] !== null);
  const total = present.reduce((n, [, w]) => n + w, 0);
  const partWeights = Object.fromEntries(present.map(([k, w]) => [k, Math.abs(total - 1) < 1e-9 ? w : round3(w / total)]));
  let score = 0;
  for (const [k, w] of present) score += (parts[k] * w) / total;
  return {
    score: round1(clamp100(score)),
    detail: {
      source_files: sourceFiles,
      test_files: count(input.testFiles),
      untested_files: untestedFiles,
      source_loc: sourceLoc,
      duplicated_lines: duplication.duplicated_lines,
      duplication,
      dead_code: deadCode,
      dead_code_possible_dynamic_use: count(input.deadCodePossibleDynamicUse),
      dead_code_test_only_use: count(input.deadCodeTestOnlyUse),
      antipatterns,
      antipattern_pairs: scored ? antipatterns.error + antipatterns.warning : 0,
      antipattern_findings: scored ? count(input.antipatternFindings) : 0,
      antipattern_counting: 'per_file_rule',
      smells,
      smell_pairs: smells.error + smells.warning + smells.info,
      smell_occurrences: smellOccurrences,
      smell_counting: 'not_scored',
      todos,
      parts,
      part_weights: partWeights,
    },
  };
}

/** The duplication methodology and numbers a quality score used (see qualityScore). */
function duplicationInput(d) {
  const lines = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  const duplicatedLines = lines(d?.duplicatedLines);
  const eligibleLines = lines(d?.totalLines);
  const available = d?.available === true && typeof d.algorithmVersion === 'string' && duplicatedLines !== null && eligibleLines !== null;
  if (!available) {
    return {
      status: 'unavailable',
      algorithm_version: null,
      reason: d?.reason ?? 'reanalysis_required',
      duplicated_lines: null,
      eligible_lines: null,
      share: null,
      includes_tests: true,
    };
  }
  const complete = d.status === 'complete';
  return {
    status: complete ? 'complete' : 'incomplete',
    algorithm_version: d.algorithmVersion,
    reason: d.reason ?? null,
    duplicated_lines: duplicatedLines,
    eligible_lines: eligibleLines,
    share: eligibleLines > 0 ? round3(duplicatedLines / eligibleLines) : 0,
    includes_tests: d.includesTests !== false,
    ...(complete ? {} : { lower_bound: true }),
  };
}

/**
 * Dependency sub-score from the commit's package versions (one entry per
 * package version; the caller merges the same version listed by several
 * lockfiles). Only advisory-checked packages count. A registry-unchecked
 * package (registryStatus not 'checked') is unknown, not healthy: it gets its
 * advisory credit only (DEPCK-002). registry_not_checked and
 * registry_not_checked_direct count every package version not
 * registry-checked, like not_checked counts the advisory side.
 *
 * @param {Array<{checkStatus: string, registryStatus?: string, isDirect: boolean, isDev?: boolean, isDeprecated?: boolean|null,
 *                 majorBehind?: number|null, licenseFlag?: string|null, maxSeverity?: string|null}>} packages
 * @returns {{score: number, detail: object} | null}  null when no package was checked
 */
export function dependencyScore(packages) {
  const rows = (packages ?? []).filter((p) => p && typeof p === 'object');
  const checked = rows.filter((p) => p.checkStatus === 'checked');
  if (checked.length === 0) return null;
  let weight = 0;
  let credit = 0;
  let direct = 0;
  let deprecated = 0;
  let majorBehind = 0;
  const vulnerable = {};
  const licenseFlags = {};
  for (const p of checked) {
    const w = p.isDirect ? DEPENDENCY_DIRECT_WEIGHT : 1;
    let c = 1;
    if (p.maxSeverity) {
      c *= ADVISORY_CREDIT[p.maxSeverity] ?? 1;
      vulnerable[p.maxSeverity] = (vulnerable[p.maxSeverity] ?? 0) + 1;
    }
    if (p.isDirect) direct++;
    weight += w;
    // Registry-unchecked (DEPCK-002): unknown, not healthy. Advisory credit only.
    if (p.registryStatus !== 'checked') {
      credit += w * c;
      continue;
    }
    if (p.isDeprecated) {
      c *= DEPRECATED_CREDIT;
      deprecated++;
    }
    if (p.licenseFlag && p.licenseFlag !== 'ok') {
      c *= LICENSE_CREDIT[p.licenseFlag] ?? 1;
      licenseFlags[p.licenseFlag] = (licenseFlags[p.licenseFlag] ?? 0) + 1;
    }
    if (Number.isFinite(p.majorBehind) && p.majorBehind > 0) {
      c *= MAJOR_BEHIND_CREDIT;
      majorBehind++;
    }
    credit += w * c;
  }
  const registryUnchecked = rows.filter((p) => p.registryStatus !== 'checked');
  return {
    score: round1(clamp100((100 * credit) / weight)),
    detail: {
      packages: rows.length,
      checked: checked.length,
      not_checked: rows.length - checked.length,
      registry_not_checked: registryUnchecked.length,
      registry_not_checked_direct: registryUnchecked.filter((p) => p.isDirect).length,
      direct,
      vulnerable,
      deprecated,
      license_flags: licenseFlags,
      major_behind: majorBehind,
      direct_weight: DEPENDENCY_DIRECT_WEIGHT,
    },
  };
}

/**
 * Secret sub-score from the commit's secret findings (metric_secret_finding),
 * each classed by its rule: 'provider' (a provider-specific key) or
 * 'entropy' (the generic high-entropy rule). Unknown kinds count as provider
 * keys. Only counts go into the detail, never a value or preview.
 *
 * @param {Array<{ruleId: string, kind: 'provider'|'entropy'}>|null} findings
 * @param {{scanned?: boolean}} [options]  scanned: false = the secret scan was off for the run
 * @returns {{score: number, detail: object} | null}  null when the scan was off
 */
export function secretScore(findings, { scanned = true } = {}) {
  if (scanned === false) return null;
  const rows = (findings ?? []).filter((f) => f && typeof f === 'object');
  let provider = 0;
  let entropy = 0;
  const rules = {};
  for (const f of rows) {
    if (f.kind === 'entropy') entropy++;
    else provider++;
    const id = String(f.ruleId ?? 'unknown');
    rules[id] = (rules[id] ?? 0) + 1;
  }
  const score = 100 * SECRET_PROVIDER_CREDIT ** provider * SECRET_ENTROPY_CREDIT ** entropy;
  return {
    score: round1(clamp100(score)),
    detail: {
      findings: rows.length,
      provider,
      entropy,
      rules,
      provider_credit: SECRET_PROVIDER_CREDIT,
      entropy_credit: SECRET_ENTROPY_CREDIT,
    },
  };
}

/**
 * Combines sub-scores into the health score: the weighted mean over the
 * sub-scores present, with their weights renormalised to sum to 1. A weight-0
 * sub-score (information only) adds nothing to the mean and gets weight 0;
 * when every sub-score present weighs 0 there is no health score (null).
 *
 * @param {Array<{key: string, score: number}>} subscores
 * @param {Record<string, number>} weights  relative weight per key (normally WEIGHTS)
 * @returns {{healthScore: number|null, weights: Record<string, number>}}  healthScore null when nothing is weighted
 */
export function combineHealthScore(subscores, weights) {
  let total = 0;
  for (const s of subscores) {
    const w = weights[s.key];
    if (!Number.isFinite(w) || w < 0) throw new Error(`healthScore: no weight for sub-score "${s.key}"; add it to WEIGHTS`);
    total += w;
  }
  const normalised = {};
  if (total === 0) {
    for (const s of subscores) normalised[s.key] = 0;
    return { healthScore: null, weights: normalised };
  }
  let sum = 0;
  for (const s of subscores) {
    normalised[s.key] = weights[s.key] / total;
    sum += s.score * normalised[s.key];
  }
  return { healthScore: round1(clamp100(sum)), weights: normalised };
}
