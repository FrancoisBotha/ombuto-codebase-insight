// Stage 5, Load reporting (FR-029/030, NFR-010, Architecture §3). Runs after
// Transform and turns the commit's metric_* / raw_* rows into the report_*
// layer: report_snapshot (health score and summary counts), report_subscore
// (one row per sub-score with data), report_hotspot (the churn x complexity
// ranking, with a computed reason) and report_risk (from the risk
// providers, ranked by severity, then score, then target, capped at
// RISK_LIMIT).
//
// The sub-scores, hotspots and risks come from the providers in
// src/worker/report/providers.js; the weights and formula from
// src/shared/report/healthScore.js (the only place weights live). A provider
// that returns null (inputs missing) writes no row and is left out of the
// health score; the remaining weights are renormalised.
//
// Anti-pattern findings (XLAP-026, FR-212) are read for the quality sub-score
// through the shared dismissal helper (notDismissed(),
// src/main/queries/antipatternDismissals.js, via providers.js), so a dismissal
// counts on the next re-run of this stage without re-running Transform.
//
// Snapshot fields:
//   - file_count, loc, languages: over metric_file (languages is JSON
//     {language: loc}, keys sorted; files without a language are left out);
//   - commit_count, author_count: commits reachable from the analysed commit
//     in raw_commit and their distinct authors (raw_author ids as-is);
//   - active_author_count: distinct authors of reachable commits committed in
//     the ACTIVE_AUTHOR_DAYS days before the analysed commit's commit time
//     (later times count, for clock skew; same window as Commit History);
//   - history counts are 0 when Transform had no history (every
//     metric_file.churn_commits NULL), as the columns are NOT NULL;
//   - test_file_count, source_file_count, untested_file_count: the Coverage
//     measure (test:source file ratio and untested files, not line
//     coverage; providers.coverageCounts over metric_file is_test/has_test);
//   - ownership_risks: 1 when single-owner (bus factor 1) files count as
//     risks, 0 when not (OVHS-006): ctx.ownershipRisks true / false, or
//     'auto' (default) = more than one author in the history window
//     (providers.historyWindowAuthorCount);
//   - generated_at is raw_snapshot.analysed_at, so re-running the stage on
//     the same inputs gives identical rows.
//
// Reads metric_* / raw_* only: never parses, never calls git, so it can be
// re-run on its own after a formula change. Idempotent: every report_* row
// for the commit is deleted and rewritten. The stage runner wraps `run` in
// one transaction.
import { WEIGHTS, WEIGHTS_VERSION, combineHealthScore } from '../../shared/report/healthScore.js';
import { normaliseOwnershipRisksSetting, resolveOwnershipRisks } from '../../shared/report/ownershipRisks.js';
import { HOTSPOT_PROVIDER, RISK_PROVIDERS, SUBSCORE_PROVIDERS, coverageCounts, historyWindowAuthorCount } from '../report/providers.js';
import { orderNewestFirst } from '../transform/churn.js';

const DAY = 86_400;

/** Window for report_snapshot.active_author_count, ending at the analysed commit's commit time. */
export const ACTIVE_AUTHOR_DAYS = 90;

/** report_risk.severity values, most severe first (ranking order). */
const SEVERITY_ORDER = Object.freeze(['critical', 'high', 'medium', 'low']);

/** Most report_risk rows kept per commit: the Overview's short list of priorities. */
export const RISK_LIMIT = 10;

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Risk ranking: severity, then score (higher first), then target, then provider order. */
function compareRisks(a, b) {
  return (
    SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
    b.score - a.score ||
    byText(a.targetRef, b.targetRef) ||
    a.order - b.order ||
    a.seq - b.seq
  );
}

function loadFiles(db, commitSha) {
  return db
    .prepare(
      `SELECT path, module_path, language, loc, function_count, complexity_sum, complexity_max,
              churn_commits, churn_lines, first_commit_at, last_commit_at,
              author_count, bus_factor, top_owner_id, top_owner_share, is_test,
              has_test, todo_count
         FROM metric_file WHERE commit_sha = ? ORDER BY path`,
    )
    .all(commitSha)
    .map((r) => ({
      path: r.path,
      modulePath: r.module_path,
      language: r.language,
      loc: r.loc,
      functionCount: r.function_count,
      complexitySum: r.complexity_sum,
      complexityMax: r.complexity_max,
      churnCommits: r.churn_commits,
      churnLines: r.churn_lines,
      firstCommitAt: r.first_commit_at,
      lastCommitAt: r.last_commit_at,
      authorCount: r.author_count,
      busFactor: r.bus_factor,
      topOwnerId: r.top_owner_id,
      topOwnerShare: r.top_owner_share,
      isTest: r.is_test === 1,
      hasTest: r.has_test,
      todoCount: r.todo_count,
    }));
}

/** Commit and author counts over history reachable from `commitSha`. */
function historyCounts(db, commitSha, snapshotCommittedAt) {
  const commits = db
    .prepare('SELECT sha, parent_shas, committed_at, author_id FROM raw_commit')
    .all()
    .map((r) => ({
      sha: r.sha,
      parentShas: r.parent_shas === '' ? [] : r.parent_shas.split(' '),
      committedAt: r.committed_at,
      authorId: r.author_id,
    }));
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const order = orderNewestFirst(commitSha, commits);
  const headAt = bySha.get(commitSha)?.committedAt ?? snapshotCommittedAt;
  const since = headAt - ACTIVE_AUTHOR_DAYS * DAY;
  const authors = new Set();
  const active = new Set();
  for (const sha of order) {
    const c = bySha.get(sha);
    authors.add(c.authorId);
    if (c.committedAt > since) active.add(c.authorId);
  }
  return { commitCount: order.length, authorCount: authors.size, activeAuthorCount: active.size };
}

function languagesOf(files) {
  const loc = new Map();
  for (const f of files) {
    if (f.language === null || f.language === undefined) continue;
    loc.set(f.language, (loc.get(f.language) ?? 0) + f.loc);
  }
  return Object.fromEntries([...loc.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function validateSubscore(provider, result) {
  if (!result || typeof result !== 'object' || !Number.isFinite(result.score) || result.score < 0 || result.score > 100) {
    throw new Error(`load_reporting: sub-score provider ${provider.key} must return { score: 0..100, detail } or null`);
  }
}

function validateRisk(providerId, r) {
  const fields = ['category', 'severity', 'title', 'detail', 'targetKind', 'targetRef'];
  const bad = fields.find((k) => typeof r?.[k] !== 'string' || r[k] === '');
  if (bad) throw new Error(`load_reporting: risk from ${providerId} needs a non-empty ${bad}`);
  if (!SEVERITY_ORDER.includes(r.severity)) throw new Error(`load_reporting: risk from ${providerId} has unknown severity ${r.severity}`);
  if (r.score !== undefined && !Number.isFinite(r.score)) throw new Error(`load_reporting: risk from ${providerId} has a non-numeric score`);
}

function validateHotspot(providerId, h) {
  const bad = ['score', 'churnCommits', 'complexitySum', 'busFactor'].find((k) => !Number.isFinite(h?.[k]));
  if (bad || typeof h.path !== 'string' || h.path === '' || typeof h.reason !== 'string' || h.reason === '') {
    throw new Error(`load_reporting: hotspot from ${providerId} needs a path, a reason and a numeric ${bad ?? 'score'}`);
  }
}

/**
 * Runs Load reporting for `ctx.commitSha` inside the transaction the stage
 * runner opened. Returns the number of report_* rows written, or
 * `{ skipped }` when there is nothing to report on (Transform wrote no
 * metric_file rows for the commit, or no sub-score has data).
 *
 * `options` overrides the provider lists and weights (tests); production
 * uses the defaults.
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string, secretScan?: boolean,
 *          secretFindingsCarried?: boolean, ownershipRisks?: 'auto'|boolean,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @param {{subscoreProviders?: ReadonlyArray<object>, riskProviders?: ReadonlyArray<object>,
 *          hotspotProvider?: object, riskLimit?: number,
 *          weights?: Record<string, number>, weightsVersion?: string}} [options]
 * @returns {number | {skipped: string}}
 */
export function runLoadReporting(ctx, options = {}) {
  const { db, commitSha } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  if (typeof commitSha !== 'string' || commitSha === '') throw new Error('load_reporting: commitSha is required');
  const {
    subscoreProviders = SUBSCORE_PROVIDERS,
    riskProviders = RISK_PROVIDERS,
    hotspotProvider = HOTSPOT_PROVIDER,
    riskLimit = RISK_LIMIT,
    weights = WEIGHTS,
    weightsVersion = WEIGHTS_VERSION,
  } = options;

  const q = {
    snapshot: db.prepare('SELECT committed_at, analysed_at FROM raw_snapshot WHERE commit_sha = ?'),
    deleteRisks: db.prepare('DELETE FROM report_risk WHERE commit_sha = ?'),
    deleteHotspots: db.prepare('DELETE FROM report_hotspot WHERE commit_sha = ?'),
    deleteSubscores: db.prepare('DELETE FROM report_subscore WHERE commit_sha = ?'),
    deleteSnapshot: db.prepare('DELETE FROM report_snapshot WHERE commit_sha = ?'),
    insertSnapshot: db.prepare(`
      INSERT INTO report_snapshot (
        commit_sha, generated_at, health_score, weights_version, file_count, loc,
        commit_count, author_count, active_author_count, languages,
        test_file_count, source_file_count, untested_file_count, ownership_risks)
      VALUES (
        @commitSha, @generatedAt, @healthScore, @weightsVersion, @fileCount, @loc,
        @commitCount, @authorCount, @activeAuthorCount, @languages,
        @testFileCount, @sourceFileCount, @untestedFileCount, @ownershipRisks)`),
    insertSubscore: db.prepare(`
      INSERT INTO report_subscore (commit_sha, score_key, score, weight, detail)
      VALUES (@commitSha, @key, @score, @weight, @detail)`),
    insertRisk: db.prepare(`
      INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref)
      VALUES (@commitSha, @rank, @category, @severity, @title, @detail, @targetKind, @targetRef)`),
    insertHotspot: db.prepare(`
      INSERT INTO report_hotspot (commit_sha, rank, path, score, churn_commits, complexity_sum, bus_factor, top_owner_id, reason)
      VALUES (@commitSha, @rank, @path, @score, @churnCommits, @complexitySum, @busFactor, @topOwnerId, @reason)`),
  };

  // Replace wholesale: children first (they also cascade from report_snapshot).
  q.deleteRisks.run(commitSha);
  q.deleteHotspots.run(commitSha);
  q.deleteSubscores.run(commitSha);
  q.deleteSnapshot.run(commitSha);

  const snap = q.snapshot.get(commitSha);
  const files = loadFiles(db, commitSha);
  if (!snap || files.length === 0) return { skipped: 'No file metrics for this commit (Transform has not written any)' };

  const total = subscoreProviders.length + riskProviders.length;
  progress({ done: 0, total, unit: 'signals', message: 'Computing health sub-scores' });
  // Hotspots first: risk providers see the ranking (untested hotspots).
  const hotspots = hotspotProvider ? hotspotProvider.rank({ db, commitSha, files }) ?? [] : [];
  for (const h of hotspots) validateHotspot(hotspotProvider.id, h);
  const ranked = hotspots.map((h, i) => Object.freeze({ ...h, rank: i + 1 }));
  // secretScan: the run's "Secret scan" setting (FR-060); only an explicit
  // false means off, so the secret sub-score is left out ("Not analysed").
  // Findings carried forward while the repo's Secret scan switch is off
  // (ctx.secretFindingsCarried, epic 32 §3, PIPE-008) are reported like
  // scanned ones. Carrying never happens while Settings has the scan off.
  // ownershipRisks: the repo's "single-owner risks" setting (OVHS-006,
  // FR-150), 'auto' resolved from the authors in the history window; when
  // false there are no ownership risks and no ownership sub-score.
  const ownership = resolveOwnershipRisks(
    normaliseOwnershipRisksSetting(ctx.ownershipRisks),
    historyWindowAuthorCount(db, commitSha),
  );
  const providerCtx = {
    db,
    commitSha,
    files,
    hotspots: ranked,
    secretScan: ctx.secretScan !== false || ctx.secretFindingsCarried === true,
    ownershipRisks: ownership.counted,
  };

  const subscores = [];
  let done = 0;
  for (const provider of subscoreProviders) {
    const result = provider.compute(providerCtx);
    done++;
    if (result === null || result === undefined) continue;
    validateSubscore(provider, result);
    subscores.push({ key: provider.key, score: result.score, detail: result.detail ?? {} });
    progress({ done, total, unit: 'signals', message: `${provider.label ?? provider.key} ready` });
  }

  const combined = combineHealthScore(subscores, weights);
  if (combined.healthScore === null) return { skipped: 'No health signal has data for this commit' };

  const risks = [];
  for (const [order, provider] of riskProviders.entries()) {
    for (const r of provider.collect(providerCtx) ?? []) {
      validateRisk(provider.id, r);
      risks.push({ ...r, score: r.score ?? 0, order, seq: risks.length });
    }
    done++;
  }
  risks.sort(compareRisks);
  risks.splice(Math.max(0, riskLimit));

  const hasHistory = files.some((f) => f.churnCommits !== null);
  const counts = hasHistory
    ? historyCounts(db, commitSha, snap.committed_at)
    : { commitCount: 0, authorCount: 0, activeAuthorCount: 0 };

  const coverage = coverageCounts(files);
  let rows = 0;
  q.insertSnapshot.run({
    commitSha,
    generatedAt: snap.analysed_at,
    healthScore: combined.healthScore,
    weightsVersion,
    fileCount: files.length,
    loc: files.reduce((n, f) => n + f.loc, 0),
    ...counts,
    languages: JSON.stringify(languagesOf(files)),
    testFileCount: coverage.testFiles,
    sourceFileCount: coverage.sourceFiles,
    untestedFileCount: coverage.untestedFiles,
    ownershipRisks: ownership.counted ? 1 : 0,
  });
  rows++;
  for (const s of subscores) {
    q.insertSubscore.run({ commitSha, key: s.key, score: s.score, weight: combined.weights[s.key], detail: JSON.stringify(s.detail) });
    rows++;
  }
  hotspots.forEach((h, i) => {
    q.insertHotspot.run({
      commitSha,
      rank: i + 1,
      path: h.path,
      score: h.score,
      churnCommits: h.churnCommits,
      complexitySum: h.complexitySum,
      busFactor: h.busFactor,
      topOwnerId: h.topOwnerId ?? null,
      reason: h.reason,
    });
    rows++;
  });
  risks.forEach((r, i) => {
    q.insertRisk.run({
      commitSha,
      rank: i + 1,
      category: r.category,
      severity: r.severity,
      title: r.title,
      detail: r.detail,
      targetKind: r.targetKind,
      targetRef: r.targetRef,
    });
    rows++;
  });
  progress({ done: total, total, unit: 'signals', message: `Health score ${combined.healthScore} from ${subscores.length} signals` });
  return rows;
}

/** Registry entry for src/worker/stages/index.js. */
export const loadReportingStage = Object.freeze({
  id: 'load_reporting',
  label: 'Load reporting',
  run: (ctx) => runLoadReporting(ctx),
});
