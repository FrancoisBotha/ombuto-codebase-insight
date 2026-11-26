// Read-only trend and delta queries for epic 14 (FR-089, FR-090, TREND-005):
// the current snapshot against the previous one. Over report_snapshot /
// report_subscore / report_risk and metric_function joined back to raw_*.
// Nothing writes.
//
// Previous snapshot: the most recently analysed other commit
// (raw_snapshot.analysed_at, then committed_at, then sha) that was analysed
// before the current one and has a report_snapshot row. Snapshots are kept per
// analysed commit (TREND-003), so after a pull it is the commit analysed before
// it; after a branch switch it is the last commit looked at. Trends start from
// the first analysed snapshot: with no previous one (or no report for the
// current commit) every query answers `hasTrend: false` with no deltas,
// never an error.
//
// Risk identity across snapshots: category + target kind + target ref + the
// title with numbers masked (titles such as "120 duplicated lines in x"
// change their counts). Secret and cycle targets are row / component ids that
// change between runs, so for them the masked title alone identifies the risk.
//
// Comparability (DUPACC-006): a delta is only a code change when both
// snapshots were scored the same way. Each snapshot's methodology is its
// report_snapshot.weights_version (the scoring formula) and the duplication
// algorithm its quality sub-score used (report_subscore.detail.duplication:
// algorithm_version, 'unavailable' when the analysis could not be used; a
// quality detail without it was written before verified duplication and is
// 'legacy'). When they differ the answer carries `comparability: {
// comparable: false, boundaries: [{ kind: 'weights' | 'duplication',
// previous, current, reason }] }` and the affected deltas are null with
// `comparable: false` (a formula change: the health score and every
// sub-score; a duplication change: the health score and quality). Across a
// duplication boundary, duplication risks are left out of new / resolved
// (their titles and sizes changed meaning) and counted in
// comparability.excludedRisks. Methodology changes are never presented as
// improvement or regression.
//
// Function identity across snapshots: path + kind + qualified name (name when
// unqualified) + its position among same-named functions in that file (by
// start line). A blob that did not change keeps its symbols, so those match
// exactly; a moved file's functions count as new.
import { KNOWN_SUBSCORES } from './reportQueries.js';
import { riskLevel } from '../../shared/report/scoreTone.js';

/** Rows returned by getComplexityDeltas when no limit is given. */
export const DEFAULT_DELTA_LIMIT = 1000;

const round1 = (n) => Math.round(n * 10) / 10;

function clampLimit(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 10_000);
}

function delta(current, previous) {
  const has = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!has(current) || !has(previous)) return { current: current ?? null, previous: previous ?? null, delta: null, direction: null };
  const d = round1(current - previous);
  return { current, previous, delta: d, direction: d > 0 ? 'up' : d < 0 ? 'down' : 'same' };
}

function snapshotRow(db, commitSha) {
  return (
    db
      .prepare(
        `SELECT r.commit_sha, r.branch, r.committed_at, r.analysed_at, s.health_score, s.generated_at
           FROM raw_snapshot r LEFT JOIN report_snapshot s ON s.commit_sha = r.commit_sha
          WHERE r.commit_sha = ?`,
      )
      .get(commitSha) ?? null
  );
}

function describeSnapshot(row) {
  return {
    commitSha: row.commit_sha,
    shortSha: row.commit_sha.slice(0, 7),
    branch: row.branch ?? null,
    committedAt: row.committed_at,
    analysedAt: row.analysed_at,
    healthScore: row.health_score ?? null,
  };
}

/**
 * The snapshot the current one is compared with: `{ commitSha, shortSha,
 * branch, committedAt, analysedAt, healthScore }`, or null when there is none
 * (first analysis) or `commitSha` itself was never analysed.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function findPreviousSnapshot(db, commitSha) {
  const current = snapshotRow(db, commitSha);
  if (!current) return null;
  const row = db
    .prepare(
      `SELECT r.commit_sha, r.branch, r.committed_at, r.analysed_at, s.health_score
         FROM raw_snapshot r JOIN report_snapshot s ON s.commit_sha = r.commit_sha
        WHERE r.commit_sha <> @sha
          AND (r.analysed_at < @analysedAt OR (r.analysed_at = @analysedAt AND r.committed_at < @committedAt))
        ORDER BY r.analysed_at DESC, r.committed_at DESC, r.commit_sha
        LIMIT 1`,
    )
    .get({ sha: commitSha, analysedAt: current.analysed_at, committedAt: current.committed_at });
  return row ? describeSnapshot(row) : null;
}

/** Scoring methodology of a reported snapshot: formula id and the duplication algorithm its quality sub-score used. */
function methodologyOf(db, commitSha) {
  const weightsVersion = db.prepare('SELECT weights_version FROM report_snapshot WHERE commit_sha = ?').pluck().get(commitSha) ?? null;
  const detail = db.prepare("SELECT detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'quality'").pluck().get(commitSha);
  let duplicationVersion = null; // no quality sub-score: nothing to compare
  if (detail !== undefined) {
    let parsed = null;
    try {
      parsed = JSON.parse(detail ?? 'null');
    } catch {
      parsed = null;
    }
    const d = parsed?.duplication;
    duplicationVersion = d && typeof d === 'object' ? d.algorithm_version ?? 'unavailable' : 'legacy';
  }
  return { weightsVersion, duplicationVersion };
}

const BOUNDARY_REASON = {
  weights: (p, c) => `The health score formula changed (${p} → ${c}), so scores before and after are not comparable.`,
  duplication: (p, c) =>
    `Duplication was measured with a different method (${p} → ${c}): verified duplication replaced or changed the earlier measure, so the quality and health scores and duplication risks are not comparable.`,
};

/** Methodology boundaries between the previous and current snapshots (see the header). */
function comparabilityOf(db, commitSha, previousSha) {
  const now = methodologyOf(db, commitSha);
  const before = methodologyOf(db, previousSha);
  const boundaries = [];
  if (now.weightsVersion !== before.weightsVersion) {
    boundaries.push({ kind: 'weights', previous: before.weightsVersion, current: now.weightsVersion, reason: BOUNDARY_REASON.weights(before.weightsVersion, now.weightsVersion) });
  }
  if (now.duplicationVersion !== null && before.duplicationVersion !== null && now.duplicationVersion !== before.duplicationVersion) {
    boundaries.push({
      kind: 'duplication',
      previous: before.duplicationVersion,
      current: now.duplicationVersion,
      reason: BOUNDARY_REASON.duplication(before.duplicationVersion, now.duplicationVersion),
    });
  }
  return { comparable: boundaries.length === 0, boundaries };
}

/** Whether a score key's delta crosses a boundary. */
function crossesBoundary(comparability, key) {
  return comparability.boundaries.some((b) => b.kind === 'weights' || (b.kind === 'duplication' && (key === 'health' || key === 'quality')));
}

/** A delta, or a non-comparable pair (delta and direction null) across a boundary. */
function comparedDelta(comparability, key, current, previous) {
  if (crossesBoundary(comparability, key)) return { current: current ?? null, previous: previous ?? null, delta: null, direction: null, comparable: false };
  return { ...delta(current, previous), comparable: true };
}

/** Duplication risks, whose titles and sizes follow the duplication algorithm (src/worker/report/providers.js). */
const isDuplicationRisk = (r) => r.category === 'quality' && /^\d+ duplicated (lines|tokens) in /.test(String(r.title));

/** The current snapshot (reported) and its previous one, or null when there is no trend. */
function trendBase(db, commitSha) {
  const current = snapshotRow(db, commitSha);
  if (!current || current.health_score === null || current.health_score === undefined) return null;
  const previous = findPreviousSnapshot(db, commitSha);
  return previous ? { current, previous } : null;
}

/**
 * Health score and sub-score deltas versus the previous snapshot (FR-089).
 * `health` and each sub-score are `{ current, previous, delta, direction }`,
 * delta rounded to one decimal, direction 'up' | 'down' | 'same' (null when a
 * side is missing). Sub-scores list every known key (report order) that either
 * side has, then any other keys. `ownershipRisks` says whether single-owner
 * files counted as risks in each snapshot and whether that changed (OVHS-007);
 * null without a trend. `comparability` lists methodology boundaries (see the
 * header, DUPACC-006); every delta carries `comparable`, and a delta across a
 * boundary is null.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {{commitSha: string, hasTrend: boolean, previous: object|null,
 *            health: {current: number, previous: number, delta: number, direction: string}|null,
 *            subscores: Array<{key: string, label: string, current: number|null, previous: number|null,
 *                              delta: number|null, direction: string|null}>,
 *            ownershipRisks: {current: boolean, previous: boolean, changed: boolean}|null}}
 */
export function getHealthTrend(db, commitSha) {
  const base = trendBase(db, commitSha);
  if (!base) return { commitSha, hasTrend: false, previous: null, health: null, subscores: [], ownershipRisks: null, comparability: null };
  const { current, previous } = base;
  const comparability = comparabilityOf(db, commitSha, previous.commitSha);

  const scores = (sha) =>
    new Map(db.prepare('SELECT score_key, score FROM report_subscore WHERE commit_sha = ?').all(sha).map((r) => [r.score_key, r.score]));
  const now = scores(commitSha);
  const before = scores(previous.commitSha);
  const known = KNOWN_SUBSCORES.filter((k) => now.has(k.key) || before.has(k.key));
  const knownKeys = new Set(KNOWN_SUBSCORES.map((k) => k.key));
  const extra = [...new Set([...now.keys(), ...before.keys()])]
    .filter((k) => !knownKeys.has(k))
    .sort()
    .map((key) => ({ key, label: key }));

  return {
    commitSha,
    hasTrend: true,
    previous,
    health: comparedDelta(comparability, 'health', current.health_score, previous.healthScore),
    subscores: [...known, ...extra].map(({ key, label }) => ({ key, label, ...comparedDelta(comparability, key, now.get(key), before.get(key)) })),
    ownershipRisks: ownershipRisksChange(db, commitSha, previous.commitSha),
    comparability,
  };
}

/**
 * Whether single-owner files counted as risks (report_snapshot.ownership_risks)
 * in the current and previous snapshots, and whether that changed (OVHS-007,
 * FR-150): a change moves the health score (the ownership sub-score is left
 * out or brought back), so trend views mark it.
 */
function ownershipRisksChange(db, commitSha, previousSha) {
  const counted = db.prepare('SELECT ownership_risks FROM report_snapshot WHERE commit_sha = ?').pluck();
  const current = counted.get(commitSha) !== 0;
  const previous = counted.get(previousSha) !== 0;
  return { current, previous, changed: current !== previous };
}

function riskKey(r) {
  const title = String(r.title).replace(/\d+/g, '#');
  const unstableRef = r.target_kind === 'secret' || r.target_kind === 'cycle';
  return [r.category, r.target_kind, unstableRef ? '' : r.target_ref, title].join('\u0000');
}

function risksOf(db, commitSha) {
  return db
    .prepare(
      `SELECT rank, category, severity, title, detail, target_kind, target_ref
         FROM report_risk WHERE commit_sha = ? ORDER BY rank`,
    )
    .all(commitSha);
}

function presentRisk(r) {
  return {
    rank: r.rank,
    category: r.category,
    severity: r.severity,
    level: riskLevel(r.severity),
    title: r.title,
    detail: r.detail,
    targetKind: r.target_kind,
    targetRef: r.target_ref,
  };
}

function countByLevel(risks) {
  const counts = { critical: 0, warning: 0, info: 0, total: risks.length };
  for (const r of risks) counts[r.level] += 1;
  return counts;
}

const emptyCounts = () => ({ critical: 0, warning: 0, info: 0, total: 0 });

/**
 * New and resolved risks versus the previous snapshot (FR-089). `newRisks`
 * are the current commit's report_risk rows (rank order) with no match in the
 * previous snapshot; `resolvedRisks` the previous snapshot's rows with no match
 * now (its rank order). Counts are per shared severity level.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function getRiskChanges(db, commitSha) {
  const base = trendBase(db, commitSha);
  if (!base) {
    return { commitSha, hasTrend: false, previous: null, newRisks: [], resolvedRisks: [], counts: { new: emptyCounts(), resolved: emptyCounts() }, comparability: null };
  }
  const comparability = comparabilityOf(db, commitSha, base.previous.commitSha);
  const acrossDuplication = comparability.boundaries.some((b) => b.kind === 'duplication');
  const now = risksOf(db, commitSha);
  const before = risksOf(db, base.previous.commitSha);
  const nowKeys = new Set(now.map(riskKey));
  const beforeKeys = new Set(before.map(riskKey));
  const changed = (rows, otherKeys) => rows.filter((r) => !otherKeys.has(riskKey(r)));
  const split = (rows) => (acrossDuplication ? [rows.filter((r) => !isDuplicationRisk(r)), rows.filter(isDuplicationRisk).length] : [rows, 0]);
  const [newRows, excludedNew] = split(changed(now, beforeKeys));
  const [resolvedRows, excludedResolved] = split(changed(before, nowKeys));
  const newRisks = newRows.map(presentRisk);
  const resolvedRisks = resolvedRows.map(presentRisk);
  return {
    commitSha,
    hasTrend: true,
    previous: base.previous,
    newRisks,
    resolvedRisks,
    counts: { new: countByLevel(newRisks), resolved: countByLevel(resolvedRisks) },
    comparability: { ...comparability, excludedRisks: { new: excludedNew, resolved: excludedResolved } },
  };
}

const FUNCTIONS_OF_COMMIT = `
  SELECT s.id AS symbol_id, s.kind, s.name, s.qualified_name, s.start_line, min(t.path) AS path,
         m.cyclomatic, m.cognitive
    FROM metric_function m
    JOIN raw_symbol s ON s.id = m.symbol_id
    JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha AND t.commit_sha = ?
   GROUP BY s.id
   ORDER BY path, s.start_line, s.id`;

/** Functions of a commit keyed by their cross-snapshot identity. */
function functionsByIdentity(db, commitSha) {
  const seen = new Map();
  const out = new Map();
  for (const r of db.prepare(FUNCTIONS_OF_COMMIT).all(commitSha)) {
    const base = [r.path, r.kind, r.qualified_name ?? r.name].join('\u0000');
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.set(`${base}\u0000${n}`, r);
  }
  return out;
}

/**
 * Per-function complexity deltas versus the previous snapshot (FR-089: the
 * Complexity screen's Δ column and Rising filter). One row per function of the
 * current commit: `{ symbolId, path, name, qualifiedName, kind, startLine,
 * cyclomatic, cognitive, previousCyclomatic, previousCognitive, delta,
 * cognitiveDelta, isNew, rising }`; `delta` is null for a function the previous
 * snapshot did not have (isNew), `rising` is delta > 0. Sorted by delta
 * descending (new functions after the matched ones), then path and line.
 * `rising` at the top level counts rising functions over the whole commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{risingOnly?: boolean, limit?: number}} [options]
 */
export function getComplexityDeltas(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit, DEFAULT_DELTA_LIMIT);
  const base = trendBase(db, commitSha);
  if (!base) return { commitSha, hasTrend: false, previous: null, total: 0, rising: 0, functions: [] };

  const before = functionsByIdentity(db, base.previous.commitSha);
  const rows = [];
  for (const [key, r] of functionsByIdentity(db, commitSha)) {
    const prev = before.get(key) ?? null;
    const d = prev ? r.cyclomatic - prev.cyclomatic : null;
    rows.push({
      symbolId: r.symbol_id,
      path: r.path,
      name: r.name,
      qualifiedName: r.qualified_name,
      kind: r.kind,
      startLine: r.start_line,
      cyclomatic: r.cyclomatic,
      cognitive: r.cognitive,
      previousCyclomatic: prev ? prev.cyclomatic : null,
      previousCognitive: prev ? prev.cognitive : null,
      delta: d,
      cognitiveDelta: prev ? r.cognitive - prev.cognitive : null,
      isNew: prev === null,
      rising: d !== null && d > 0,
    });
  }
  rows.sort(
    (a, b) =>
      (a.delta === null) - (b.delta === null) ||
      (b.delta ?? 0) - (a.delta ?? 0) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) ||
      a.startLine - b.startLine,
  );
  const rising = rows.filter((r) => r.rising).length;
  const selected = options.risingOnly === true ? rows.filter((r) => r.rising) : rows;
  return { commitSha, hasTrend: true, previous: base.previous, total: rows.length, rising, functions: selected.slice(0, limit) };
}

/** A short Welcome-row label for what changed at the last analysis, e.g. "1 new critical". */
function changeLabel(newCounts, resolvedCounts) {
  if (newCounts.critical > 0) return `${newCounts.critical} new critical`;
  if (newCounts.warning > 0) return `${newCounts.warning} new ${newCounts.warning === 1 ? 'warning' : 'warnings'}`;
  if (newCounts.info > 0) return `${newCounts.info} new ${newCounts.info === 1 ? 'risk' : 'risks'}`;
  if (resolvedCounts.total > 0) return `${resolvedCounts.total} resolved`;
  return 'No new risks';
}

/**
 * What changed at a repo's last analysis, for Welcome's recent rows (FR-090):
 * for `commitSha`, or without one the most recently analysed reported
 * snapshot. `{ commitSha, analysedAt, hasTrend, previous, healthScore,
 * healthDelta, newRisks, resolvedRisks (counts per level), label }`; label is
 * null for a first analysis. Null when no snapshot has been reported.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string|null} [commitSha]
 */
export function getChangeSummary(db, commitSha = null) {
  const sha =
    typeof commitSha === 'string' && commitSha !== ''
      ? commitSha
      : db
          .prepare(
            `SELECT r.commit_sha FROM raw_snapshot r JOIN report_snapshot s ON s.commit_sha = r.commit_sha
              ORDER BY r.analysed_at DESC, r.committed_at DESC, r.commit_sha LIMIT 1`,
          )
          .get()?.commit_sha;
  if (!sha) return null;
  const current = snapshotRow(db, sha);
  if (!current || current.health_score === null || current.health_score === undefined) return null;

  const health = getHealthTrend(db, sha);
  const risks = getRiskChanges(db, sha);
  return {
    commitSha: sha,
    analysedAt: current.analysed_at,
    hasTrend: health.hasTrend,
    previous: health.previous,
    healthScore: current.health_score,
    healthDelta: health.health?.delta ?? null,
    comparable: health.comparability?.comparable ?? null,
    newRisks: risks.counts.new,
    resolvedRisks: risks.counts.resolved,
    label: health.hasTrend ? changeLabel(risks.counts.new, risks.counts.resolved) : null,
  };
}
