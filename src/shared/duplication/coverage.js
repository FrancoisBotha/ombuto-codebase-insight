// Duplicated-line coverage of one commit's stored duplication analysis
// (DUPACC-005, shared by DUPACC-006). One implementation for every consumer:
// Code Quality's stat strip (src/main/queries/duplicationQueries.js, which
// caches it), the report quality sub-score and duplication risks
// (src/worker/report/providers.js) and, through them, the Share Report.
//
//   - Only an analysis recorded by the current DUPLICATION_VERSION with
//     status complete or incomplete is available. Legacy rows, another version
//     or status unavailable answer `available: false`, reason
//     'reanalysis_required' and a zero numerator that consumers must not
//     present as "no duplication".
//   - Numerator: lines from the first to the last matched token of every
//     instance of a current group, unioned once per path. Instances outside
//     the eligible set, without a verified token span or past their file's
//     last line are left out and counted as outOfScopeInstances.
//   - Denominator: physical lines of the eligible files
//     (src/shared/duplication/eligibility.js, the policy detection uses).
//     Tests are included.
// Read-only; no clamping.
import { DUPLICATION_VERSION, DUPLICATION_DEFINITIONS } from './contract.js';
import { eligibleScope } from './eligibility.js';

/** The commit's metric_duplication_analysis row, or null. */
export function duplicationAnalysisOf(db, commitSha) {
  return db.prepare('SELECT * FROM metric_duplication_analysis WHERE commit_sha = ?').get(commitSha) ?? null;
}

/** Whether an analysis row was recorded by the current algorithm and can be shown. */
export const isCurrentAnalysis = (analysis) =>
  analysis?.algorithm_version === DUPLICATION_VERSION && ['complete', 'incomplete'].includes(analysis.status);

/** Whether an instance row has a verified token span and sane lines. */
export const verifiedSpan = (r) =>
  Number.isInteger(r.start_token) && r.start_token >= 0 && Number.isInteger(r.end_token) && r.end_token > r.start_token &&
  Number.isInteger(r.start_line) && r.start_line >= 1 && Number.isInteger(r.end_line) && r.end_line >= r.start_line;

/**
 * Duplicated-line coverage (see the header): `{ commitSha, available,
 * algorithmVersion, status, incomplete, reason, candidates, verified,
 * skipped, clusters, instances, duplicatedLines, totalLines, share,
 * eligibleFiles, outOfScopeInstances, includesTests, definition }`.
 * candidates / verified / skipped are the analysis counters as stored (null
 * when unavailable); an incomplete analysis is explained from them
 * (duplicationIncompleteText, DUPHL-004).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function computeDuplicationCoverage(db, commitSha) {
  const analysis = duplicationAnalysisOf(db, commitSha);
  const available = isCurrentAnalysis(analysis);
  const scope = eligibleScope(db, commitSha);
  let clusters = 0;
  let instances = 0;
  let outOfScopeInstances = 0;
  let duplicatedLines = 0;
  if (available) {
    const dup = db
      .prepare(
        `SELECT COUNT(*) AS clusters, COALESCE(SUM(instance_count), 0) AS instances
         FROM metric_duplication_cluster WHERE commit_sha = ? AND algorithm_version = ?`,
      )
      .get(commitSha, DUPLICATION_VERSION);
    clusters = dup.clusters;
    instances = dup.instances;
    const spans = new Map();
    for (const r of db
      .prepare(
        `SELECT i.path, i.start_line, i.end_line, i.start_token, i.end_token
         FROM metric_duplication_instance i
         JOIN metric_duplication_cluster c ON c.commit_sha = i.commit_sha AND c.cluster_id = i.cluster_id
         WHERE i.commit_sha = ? AND c.algorithm_version = ?`,
      )
      .iterate(commitSha, DUPLICATION_VERSION)) {
      const fileLines = scope.lines.get(r.path);
      if (fileLines === undefined || !verifiedSpan(r) || r.end_line > fileLines) {
        outOfScopeInstances++;
        continue;
      }
      let list = spans.get(r.path);
      if (!list) spans.set(r.path, (list = []));
      list.push([r.start_line, r.end_line]);
    }
    for (const list of spans.values()) {
      list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let [s, e] = list[0];
      for (const [s2, e2] of list.slice(1)) {
        if (s2 <= e) e = Math.max(e, e2);
        else {
          duplicatedLines += e - s + 1;
          [s, e] = [s2, e2];
        }
      }
      duplicatedLines += e - s + 1;
    }
  }
  return {
    commitSha,
    available,
    algorithmVersion: available ? DUPLICATION_VERSION : null,
    status: available ? analysis.status : null,
    incomplete: !available || analysis.status !== 'complete',
    reason: available ? analysis.reason ?? null : 'reanalysis_required',
    candidates: available ? analysis.candidate_count : null,
    verified: available ? analysis.verified_count : null,
    skipped: available ? analysis.skipped_count : null,
    clusters,
    instances,
    duplicatedLines,
    totalLines: scope.eligibleLines,
    share: scope.eligibleLines > 0 ? duplicatedLines / scope.eligibleLines : 0,
    eligibleFiles: scope.eligibleFiles,
    outOfScopeInstances,
    includesTests: DUPLICATION_DEFINITIONS.includesTests,
    definition: DUPLICATION_DEFINITIONS.percentage,
  };
}
