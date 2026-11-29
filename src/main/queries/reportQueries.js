// Read-only report queries for epic 5 (FR-029..FR-032): the Overview's
// summary strip, health score and sub-scores, the key risks, the top hotspots
// and mini treemap, and the lightweight score + tone for the sidebar pill and
// Welcome rows. Over the report_* layer written by the Load reporting stage
// (src/worker/stages/loadReporting.js), joined back to metric_file / raw_* for
// display fields. Nothing writes.
//
// Not reported yet: when the load stage has not run for the commit (or was
// skipped), there is no report_snapshot row and every query returns nulls /
// empty lists, never an error. The sub-score list then holds every known key
// as 'not_analysed'.
//
// Identities (AUTHID-008, epic 46 FR-229): contributor counts are human
// identities (report_snapshot, AUTHID-007), bots and agents are a separate
// `automation` count, top owners are named by their identity, and the
// machine-authored share comes per hotspot and for the repository
// (identityQueries.js).
import { SUBSCORE_PROVIDERS, historyWindowAuthorCount } from '../../worker/report/providers.js';
import { automationCounts, blamedLinesSql, identityJoin, machineShareOf, repoMachineLines } from './identityQueries.js';
import { ownershipRisksStatus } from '../../shared/report/ownershipRisks.js';
import { orderNewestFirst } from '../../worker/transform/churn.js';
import { healthTone, isInformationOnly, riskLevel, subscoreTone } from '../../shared/report/scoreTone.js';
import { codeSizeOf } from '../../shared/files/codeSize.js';

const DAY = 86_400;

/** Sub-scores the Overview always lists, in report order (the providers' keys and labels). */
export const KNOWN_SUBSCORES = Object.freeze(SUBSCORE_PROVIDERS.map((p) => Object.freeze({ key: p.key, label: p.label ?? p.key })));

/** Rows in the Overview's Top Hotspots card when no limit is given. */
export const DEFAULT_TOP_HOTSPOTS = 5;

/** Most report_hotspot rows sent for the Overview's mini treemap when no limit is given. */
export const DEFAULT_TREEMAP_LIMIT = 200;

const isProvisional = (weightsVersion) => typeof weightsVersion === 'string' && weightsVersion.startsWith('provisional');

function clampLimit(value, fallback) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.floor(n);
}

function parseJson(text) {
  if (text === null || text === undefined) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function snapshotOf(db, commitSha) {
  return db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(commitSha) ?? null;
}

/** Oldest commit time reachable from `commitSha` (repo age); null without history. */
function firstCommitAt(db, commitSha) {
  const commits = db
    .prepare('SELECT sha, parent_shas, committed_at FROM raw_commit')
    .all()
    .map((r) => ({ sha: r.sha, parentShas: r.parent_shas === '' ? [] : r.parent_shas.split(' '), committedAt: r.committed_at }));
  if (commits.length === 0) return null;
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  let first = null;
  for (const sha of orderNewestFirst(commitSha, commits)) {
    const at = bySha.get(sha).committedAt;
    if (first === null || at < first) first = at;
  }
  return first;
}

/** Source / test lines of code of the commit's metric_file rows (SCORE-005), roles as in Load reporting. */
function codeSplit(db, commitSha) {
  const files = db
    .prepare(
      `SELECT m.path, m.language, m.loc, b.is_generated
         FROM metric_file m
         LEFT JOIN raw_tree_entry t ON t.commit_sha = m.commit_sha AND t.path = m.path
         LEFT JOIN raw_blob b ON b.blob_sha = t.blob_sha
        WHERE m.commit_sha = ?`,
    )
    .all(commitSha)
    .map((r) => ({ path: r.path, language: r.language, loc: r.loc, isGenerated: r.is_generated === 1 }));
  const { sourceLoc, testLoc } = codeSizeOf(files);
  return { sourceLoc, testLoc };
}

function subscoreList(rows) {
  const byKey = new Map(rows.map((r) => [r.score_key, r]));
  const entry = (key, label, r) =>
    r
      ? {
          key,
          label,
          status: 'analysed',
          score: r.score,
          weight: r.weight,
          // SCORE-003: a weight-0 sub-score is information only, drawn in the neutral tone.
          tone: isInformationOnly(r) ? 'neutral' : subscoreTone(r.score),
          informationOnly: isInformationOnly(r),
          detail: parseJson(r.detail),
        }
      : { key, label, status: 'not_analysed', score: null, weight: null, tone: 'neutral', informationOnly: false, detail: null };
  const known = KNOWN_SUBSCORES.map(({ key, label }) => entry(key, label, byKey.get(key)));
  // Keys written by a provider this build does not list (kept, after the known ones).
  const knownKeys = new Set(KNOWN_SUBSCORES.map((k) => k.key));
  const extra = rows.filter((r) => !knownKeys.has(r.score_key)).map((r) => entry(r.score_key, r.score_key, r));
  return [...known, ...extra];
}

/**
 * The Overview: summary strip, health score with tone, weights version,
 * provisional flag and the sub-score list. Sub-scores: every known key (in
 * report order) with `status` 'analysed' (score, weight, detail from
 * report_subscore) or 'not_analysed' (no row: the signal had no data, or the
 * load stage has not run; score / weight / detail null). `informationOnly`
 * is true for a stored weight-0 sub-score (SCORE-003): it is not part of the
 * health score and its tone is neutral.
 *
 * Summary: languages as [{language, loc, share}] largest first (share of
 * the summed language loc); files is every analysed file; loc (from the
 * snapshot), sourceLoc and testLoc are lines of code of the files of role
 * source / test only (SCORE-005, FR-247; a snapshot written before SCORE-005
 * stored loc over every file, so loc drops once on re-analysis); contributors
 * (human identities) and commits over history reachable from the commit;
 * automation (distinct bot and agent identities among those commits' authors,
 * with `bots` and `agents`); machineShare, the sum of machine_lines over the
 * sum of blamed lines of the source files (null when none was blamed), with
 * machineLines, assistedLines and blamedLines (AUTHID-008); ageDays from the oldest
 * reachable commit to HEAD's commit time (null without history); cycles is
 * the commit's metric_cycle row count (import cycles between modules, 0 when
 * there are none, MODST-005); coverage is the Coverage measure from the
 * snapshot (CQUAL-006): test files, source files (files that can have a
 * test), untested source files and the test:source file ratio (null without
 * source files). File counts, not line coverage.
 *
 * ownershipRisks (OVHS-006, FR-150): whether single-owner files were counted
 * as risks for this snapshot (report_snapshot.ownership_risks), the repo's
 * current setting, whether the value comes from 'auto', a reason for the UI
 * ("Off for this repo" and why) and `pending` when the setting changed since
 * (see shared/report/ownershipRisks.ownershipRisksStatus); null when not
 * reported yet.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{ownershipRisksSetting?: 'auto'|boolean}} [options]  the repo's stored setting (default 'auto')
 */
export function getReportOverview(db, commitSha, options = {}) {
  const snap = snapshotOf(db, commitSha);
  const subRows = snap ? db.prepare('SELECT score_key, score, weight, detail FROM report_subscore WHERE commit_sha = ?').all(commitSha) : [];
  const base = { commitSha, available: snap !== null, subscores: subscoreList(subRows) };
  if (!snap) {
    return {
      ...base,
      generatedAt: null,
      healthScore: null,
      tone: healthTone(null),
      weightsVersion: null,
      provisional: null,
      ownershipRisks: null,
      summary: null,
    };
  }
  const ownershipRisks = ownershipRisksStatus({
    counted: snap.ownership_risks !== 0,
    setting: options.ownershipRisksSetting,
    authorCount: historyWindowAuthorCount(db, commitSha),
  });

  const langLoc = parseJson(snap.languages) ?? {};
  const langTotal = Object.values(langLoc).reduce((n, v) => n + v, 0);
  const languages = Object.entries(langLoc)
    .map(([language, loc]) => ({ language, loc, share: langTotal > 0 ? loc / langTotal : 0 }))
    .sort((a, b) => b.loc - a.loc || (a.language < b.language ? -1 : a.language > b.language ? 1 : 0));

  const headCommittedAt = db.prepare('SELECT committed_at FROM raw_snapshot WHERE commit_sha = ?').get(commitSha)?.committed_at ?? null;
  const first = snap.commit_count > 0 ? firstCommitAt(db, commitSha) : null;
  const ageDays = first === null || headCommittedAt === null ? null : Math.max(0, Math.floor((headCommittedAt - first) / DAY));
  const { automation, bots, agents } = automationCounts(db, commitSha);

  return {
    ...base,
    generatedAt: snap.generated_at,
    healthScore: snap.health_score,
    tone: healthTone(snap.health_score),
    weightsVersion: snap.weights_version,
    provisional: isProvisional(snap.weights_version),
    ownershipRisks,
    summary: {
      files: snap.file_count,
      loc: snap.loc,
      ...codeSplit(db, commitSha),
      languages,
      contributors: snap.author_count,
      activeContributors: snap.active_author_count,
      automation,
      bots,
      agents,
      ...repoMachineLines(db, commitSha),
      commits: snap.commit_count,
      firstCommitAt: first,
      headCommittedAt,
      ageDays,
      cycles: db.prepare('SELECT COUNT(*) AS n FROM metric_cycle WHERE commit_sha = ?').get(commitSha).n,
      coverage: {
        testFiles: snap.test_file_count,
        sourceFiles: snap.source_file_count,
        untestedFiles: snap.untested_file_count,
        testToSourceRatio: snap.source_file_count > 0 ? Math.round((snap.test_file_count / snap.source_file_count) * 100) / 100 : null,
      },
    },
  };
}

/**
 * The key risks: report_risk rows in rank order, each with its target
 * (target_kind / target_ref) for deep linking and `level`, the shared
 * severity system's key (critical | warning | info).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{limit?: number}} [options]  no limit = every stored risk
 */
export function getReportRisks(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit, -1);
  const risks = db
    .prepare(
      `SELECT rank, category, severity, title, detail, target_kind, target_ref
         FROM report_risk WHERE commit_sha = ? ORDER BY rank LIMIT ?`,
    )
    .all(commitSha, limit)
    .map((r) => ({
      rank: r.rank,
      category: r.category,
      severity: r.severity,
      level: riskLevel(r.severity),
      title: r.title,
      detail: r.detail,
      targetKind: r.target_kind,
      targetRef: r.target_ref,
    }));
  return { commitSha, risks };
}

const HOTSPOT_ROWS = `
  SELECT h.rank, h.path, h.score, h.churn_commits, h.complexity_sum, h.bus_factor, h.reason,
         COALESCE(om.display_name, o.name) AS top_owner_name, m.module_path, m.language, m.loc,
         m.machine_lines, ${blamedLinesSql('t')} AS blamed_lines
    FROM report_hotspot h
    LEFT JOIN raw_author o ON o.id = h.top_owner_id
    ${identityJoin('om', 'h.top_owner_id')}
    LEFT JOIN metric_file m ON m.commit_sha = h.commit_sha AND m.path = h.path
    LEFT JOIN raw_tree_entry t ON t.commit_sha = h.commit_sha AND t.path = h.path
   WHERE h.commit_sha = ?
   ORDER BY h.rank
   LIMIT ?`;

/**
 * The stored hotspot ranking (report_hotspot) by path, for the Hotspots
 * screen (historyQueries.getHotspots). Empty when the load stage has not run.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {Map<string, {rank: number, score: number, reason: string}>}
 */
export function getReportHotspotRanks(db, commitSha) {
  const rows = db.prepare('SELECT rank, path, score, reason FROM report_hotspot WHERE commit_sha = ? ORDER BY rank').all(commitSha);
  return new Map(rows.map((r) => [r.path, { rank: r.rank, score: r.score, reason: r.reason }]));
}

/**
 * The Overview's Top Hotspots: the first `limit` report_hotspot rows with
 * their reason, top owner identity's name and machine share (machine lines
 * over blamed lines, null without blame; AUTHID-008), plus `treemap`, the first
 * `treemapLimit` rows of the same ranking (path, module, language, loc,
 * score) for the mini treemap. `total` is the number of ranked files.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{limit?: number, treemapLimit?: number}} [options]
 */
export function getTopHotspots(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit, DEFAULT_TOP_HOTSPOTS);
  const treemapLimit = clampLimit(options.treemapLimit, DEFAULT_TREEMAP_LIMIT);
  const rows = db.prepare(HOTSPOT_ROWS).all(commitSha, Math.max(limit, treemapLimit));
  const total = db.prepare('SELECT COUNT(*) AS n FROM report_hotspot WHERE commit_sha = ?').get(commitSha).n;
  const hotspots = rows.slice(0, limit).map((r) => ({
    rank: r.rank,
    path: r.path,
    modulePath: r.module_path ?? '',
    language: r.language ?? null,
    loc: r.loc ?? 0,
    score: r.score,
    churnCommits: r.churn_commits,
    complexitySum: r.complexity_sum,
    busFactor: r.bus_factor,
    topOwnerName: r.top_owner_name ?? null,
    machineShare: machineShareOf(r.machine_lines, r.blamed_lines),
    reason: r.reason,
  }));
  const treemap = rows.slice(0, treemapLimit).map((r) => ({
    rank: r.rank,
    path: r.path,
    modulePath: r.module_path ?? '',
    language: r.language ?? null,
    loc: r.loc ?? 0,
    score: r.score,
  }));
  return { commitSha, total, hotspots, treemap };
}

/**
 * The lightweight health score for the sidebar pill and Welcome rows: score,
 * tone and badge label. For `commitSha` (the open repo's HEAD), or without
 * one, the most recently generated snapshot (a recent repo that is not open).
 * Null when the load stage has not run.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string|null} [commitSha]
 * @returns {{commitSha: string, score: number, tone: string, label: string|null,
 *            weightsVersion: string, provisional: boolean} | null}
 */
export function getHealthScore(db, commitSha = null) {
  const snap =
    typeof commitSha === 'string' && commitSha !== ''
      ? snapshotOf(db, commitSha)
      : db
          .prepare(
            `SELECT s.* FROM report_snapshot s JOIN raw_snapshot r ON r.commit_sha = s.commit_sha
              ORDER BY s.generated_at DESC, r.committed_at DESC, s.commit_sha LIMIT 1`,
          )
          .get() ?? null;
  if (!snap) return null;
  return {
    commitSha: snap.commit_sha,
    score: snap.health_score,
    ...healthTone(snap.health_score),
    weightsVersion: snap.weights_version,
    provisional: isProvisional(snap.weights_version),
  };
}
