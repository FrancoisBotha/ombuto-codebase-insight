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
// never AI. `score` (default 0, higher = worse) orders risks within a
// severity. The stage ranks all risks by severity, then score, then target,
// and keeps the first RISK_LIMIT.
//
// The hotspot provider (HOTSPOT_PROVIDER, one) ranks report_hotspot.
//
// `ctx` is `{ db, commitSha, files }`: `files` are the commit's metric_file
// rows (camelCase, ordered by path), loaded once by the stage. Providers read
// metric_* / raw_* only: no parsing, no git.
import { churnConcentrationScore, complexityScore, ownershipBusFactorScore } from '../../shared/report/healthScore.js';
import { churnComplexityScore, compareRankValues, hotspotReason } from '../../shared/history/hotspotMetrics.js';
import { BAND_CUTOFFS, bandOf } from '../transform/complexityBands.js';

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

// --- Hotspots (report_hotspot) ----------------------------------------------------------

/**
 * The hotspot provider: `rank(ctx)` returns the report_hotspot rows in rank
 * order (without `rank`, which the stage assigns). Same score and order as
 * the interim Hotspots query (src/main/queries/historyQueries.js): both use
 * `churnComplexityScore` and `compareRankValues`. Only files with known churn
 * and a bus factor are ranked (report_hotspot.churn_commits and bus_factor
 * are NOT NULL), so without history there are no hotspots, and a file that
 * was not blamed (binary, generated, empty, blame failed) is left out.
 */
export const HOTSPOT_PROVIDER = Object.freeze({
  id: 'churn_x_complexity',
  rank: ({ files }) =>
    files
      .filter((f) => f.churnCommits !== null && f.busFactor !== null)
      .map((f) => ({ file: f, score: churnComplexityScore(f) }))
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

/** Severity of a bus-factor-1 file's ownership risk. */
export function ownershipSeverity(topOwnerShare, loc) {
  if (topOwnerShare >= OWNERSHIP_SILOED_SHARE) {
    if (loc >= OWNERSHIP_LOC.critical) return 'critical';
    if (loc >= OWNERSHIP_LOC.high) return 'high';
    return 'medium';
  }
  return loc >= OWNERSHIP_LOC.critical ? 'medium' : 'low';
}

/**
 * Ownership risks: one per file with bus factor 1 (one author owns at least
 * half its lines, from blame). Score = loc x top owner share (siloed lines).
 * Files without history or blame (bus_factor / top_owner_share NULL) and
 * empty files produce nothing.
 */
function ownershipRisks({ db, files }) {
  const candidates = files.filter(
    (f) => f.churnCommits !== null && f.busFactor === 1 && f.topOwnerShare !== null && f.loc > 0,
  );
  if (candidates.length === 0) return [];
  const nameOf = db.prepare('SELECT name FROM raw_author WHERE id = ?');
  return candidates.map((f) => {
    const owner = (f.topOwnerId === null ? null : nameOf.get(f.topOwnerId)?.name) || 'One author';
    const pct = Math.round(f.topOwnerShare * 100);
    return {
      category: 'ownership',
      severity: ownershipSeverity(f.topOwnerShare, f.loc),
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

/** Risk providers. Epics 6-9 append theirs. */
export const RISK_PROVIDERS = Object.freeze([
  Object.freeze({ id: 'complexity', collect: complexityRisks }),
  Object.freeze({ id: 'ownership', collect: ownershipRisks }),
]);
