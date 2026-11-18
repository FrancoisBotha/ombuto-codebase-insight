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
// `{ category, severity, title, detail, targetKind, targetRef }` (see
// report_risk in docs/Data Model/Schema.ddl); `detail` is computed text,
// never AI. The stage ranks all risks by severity, then provider order.
//
// `ctx` is `{ db, commitSha, files }`: `files` are the commit's metric_file
// rows (camelCase, ordered by path), loaded once by the stage. Providers read
// metric_* / raw_* only: no parsing, no git.
import { churnConcentrationScore, complexityScore, ownershipBusFactorScore } from '../../shared/report/healthScore.js';

/** Function counts per complexity band for the commit's functions. */
function bandCounts(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT m.band AS band, COUNT(*) AS n
         FROM (SELECT DISTINCT f.symbol_id AS symbol_id
                 FROM raw_function f
                 JOIN raw_tree_entry t ON t.blob_sha = f.blob_sha
                WHERE t.commit_sha = ?) s
         JOIN metric_function m ON m.symbol_id = s.symbol_id
        GROUP BY m.band`,
    )
    .all(commitSha);
  const counts = {};
  for (const r of rows) counts[r.band] = r.n;
  return counts;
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
    compute: ({ files }) =>
      ownershipBusFactorScore(files.filter((f) => f.busFactor !== null).map((f) => ({ busFactor: f.busFactor, loc: f.loc }))),
  }),
]);

/** Risk providers. Complexity and ownership risks arrive with OVHS-002; Epics 6-9 add theirs. */
export const RISK_PROVIDERS = Object.freeze([]);
