// The Share Report model (epic 22 FR-151, FR-152, NFR-044, SHARE-001), built
// in main from the existing read-only query modules for one analysed commit:
// reportQueries, trendQueries, qualityQueries, antipatternQueries,
// dependencyQueries, the secret findings table and the Epic 17 module graph
// diagram model. Nothing writes.
// The renderers (HTML, Markdown, badges) and the export are later tickets;
// they only ever see this model.
//
// Metrics, file paths and package / rule names only (FR-152, NFR-044):
//   - nothing here reads raw_blob_content or the FTS tables, and no query
//     selects a secret's masked preview or a TODO's text (the dismissed secret
//     findings come as ids from dismissedSecretFindingIds, which hashes the
//     preview and returns nothing else; QFP-007);
//   - secret risks are rebuilt from the finding's rule and path (the stored
//     risk text names the line and the masked preview);
//   - contributor names are replaced with "Contributor A", "Contributor B", ...
//     unless options.includeNames is true. The mapping is one per report and
//     one alias per identity (metric_author, AUTHID-008): human identities by
//     commit count (most first), then name, so the same person has the same
//     alias in every section, under any of their author records; bots and
//     agents are "Bot A" / "Agent A" and take no contributor letter. Names
//     inside free text (risk details, hotspot reasons) are replaced too.
//   - contributors counts human identities; bots and agents are the
//     separate `automation` count (model.contributors and the summary).
//
// Sections (REPORT_SECTION_KEYS order): summary, health, trend, hotspots,
// risks, quality, antipatterns, deps, secrets, architecture, narrative. Each is
// `{ key, label, available, reason, ...data }`; `available: false` comes with
// a reason ("No previous analysis to compare with", "The secret scan is
// off", "No dependencies found", ...) and no data, so the report never shows
// an empty section. `availability` lists every section (selected or not) for
// the section checklist. The AI narrative's state and stored text come from
// the AI service as options.narrative (SHARE-006); this module never reads an
// ai_* table (NFR-018).
import { getReportOverview, getReportRisks, getTopHotspots } from '../queries/reportQueries.js';
import { getHealthTrend, getRiskChanges } from '../queries/trendQueries.js';
import { getQualityStats } from '../queries/qualityQueries.js';
import { getAntipatternFindings, getAntipatternStats, MAX_ANTIPATTERN_LIMIT } from '../queries/antipatternQueries.js';
import { getDependencies, countTestLockfiles } from '../queries/dependencyQueries.js';
import { testLockfilesText } from '../../shared/report/dependencyCheckText.js';
import { dismissedSecretFindingIds } from '../queries/secretDismissals.js';
import { getDiagram } from '../diagrams/diagramQueries.js';
import { stageReason } from '../diagrams/diagramContext.js';
import { SECRET_RULES, SEVERITY_PROVIDER } from '../../shared/secretRules.js';
import { riskLevel } from '../../shared/report/scoreTone.js';
import { SMELL_COUNTING_RULE } from '../../shared/report/healthScore.js';
import { qualityPartRows } from '../../shared/report/qualityParts.js';
import {
  REPORT_SECTION_KEYS,
  REPORT_SECTION_LABELS,
  normaliseReportSections,
  contributorAlias,
} from '../../shared/report/reportSections.js';

/** Bump when the model's shape changes incompatibly (renderers check it). */
export const REPORT_MODEL_VERSION = 1;

/** Modules kept in the architecture graph: the largest by lines of code (A4 width). */
export const DEFAULT_ARCHITECTURE_MODULES = 20;
/** Rows in Top hotspots. */
export const DEFAULT_REPORT_HOTSPOTS = 10;
/** Rows in Key risks. */
export const DEFAULT_REPORT_RISKS = 25;
/** Rows in each dependency list (vulnerable, outdated, licence flags). */
export const DEFAULT_REPORT_PACKAGES = 10;
/** Rows in the secrets path list. */
export const DEFAULT_SECRET_PATHS = 50;
/** Rows in the anti-patterns path list. */
export const DEFAULT_ANTIPATTERN_PATHS = 50;

export const NOT_ANALYSED_REASON = 'This commit has not been analysed yet.';
export const NO_REPO_REASON = 'Analyse a repository first.';
export const NARRATIVE_REASON = 'The AI narrative is not generated yet.';

const DAY = 86_400;
const SEVERITIES = Object.freeze(['critical', 'high', 'moderate', 'low']);
const RULES_BY_ID = new Map(SECRET_RULES.map((r) => [r.id, r]));

const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function section(key, available, reason, data = {}) {
  return { key, label: REPORT_SECTION_LABELS[key], available, reason: available ? null : reason, ...(available ? data : {}) };
}

const unavailable = (key, reason) => section(key, false, reason);

// --- contributors -------------------------------------------------------------------------

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The report's contributor mapping, one alias per identity (AUTHID-008, epic
 * 46 NFR-081). `name(n)` maps one author name; `text(s)` replaces every known
 * author name in free text (whole words, longest name first). Identity
 * functions when names are included.
 *
 * Identities come from metric_author (an author record without a row is its
 * own human identity). Human identities are "Contributor A", "Contributor
 * B", ... by commit count over all their records (most first), then display
 * name; bot and agent identities are "Bot A", "Agent A", ... the same way, so
 * they never take a contributor letter. Every name an identity goes by (its
 * display name and each member record's name) maps to its alias; a name two
 * identities share keeps the first identity's alias.
 */
function contributorMapper(db, includeNames) {
  if (includeNames) return { name: (n) => n ?? null, text: (s) => s ?? null };
  const records = db
    .prepare(
      `SELECT a.id, a.name, COALESCE(m.identity_id, a.id) AS identity_id, COALESCE(m.display_name, a.name) AS display_name,
              COALESCE(m.kind, 'human') AS kind, (SELECT COUNT(*) FROM raw_commit c WHERE c.author_id = a.id) AS commits
         FROM raw_author a LEFT JOIN metric_author m ON m.author_id = a.id
        ORDER BY a.id`,
    )
    .all();
  const identities = new Map();
  for (const r of records) {
    const e = identities.get(r.identity_id) ?? { displayName: r.display_name, kind: r.kind, commits: 0, names: [] };
    if (r.id === r.identity_id) {
      e.displayName = r.display_name;
      e.kind = r.kind;
    }
    e.commits += r.commits;
    e.names.push(r.name);
    identities.set(r.identity_id, e);
  }
  const ordered = [...identities.values()].sort((a, b) => b.commits - a.commits || byString(a.displayName, b.displayName));
  const counters = { human: 0, bot: 0, agent: 0 };
  const alias = new Map();
  for (const e of ordered) {
    const kind = e.kind === 'bot' || e.kind === 'agent' ? e.kind : 'human';
    const letterAlias = contributorAlias(counters[kind]++);
    const label = kind === 'human' ? letterAlias : letterAlias.replace(/^Contributor/, kind === 'bot' ? 'Bot' : 'Agent');
    for (const n of [e.displayName, ...e.names]) {
      if (typeof n === 'string' && n.trim() !== '' && !alias.has(n)) alias.set(n, label);
    }
  }
  const names = [...alias.keys()].sort((a, b) => b.length - a.length || byString(a, b));
  const pattern =
    names.length > 0 ? new RegExp(`(?<![\\p{L}\\p{N}_])(?:${names.map(escapeRegExp).join('|')})(?![\\p{L}\\p{N}_])`, 'gu') : null;
  return {
    name: (n) => (n === null || n === undefined ? null : alias.get(n) ?? 'Contributor'),
    text: (s) => (typeof s === 'string' && pattern ? s.replace(pattern, (m) => alias.get(m) ?? m) : s ?? null),
  };
}

// --- secrets ------------------------------------------------------------------------------

function ruleInfo(ruleId) {
  const rule = RULES_BY_ID.get(ruleId);
  const provider = rule?.severity === SEVERITY_PROVIDER;
  return { ruleLabel: rule?.title ?? ruleId, severity: provider ? 'critical' : 'warning', provider };
}

/** Rule and path of a finding by id (no line, no preview), or null. */
function findingOf(db, id) {
  const n = Number(id);
  if (!Number.isInteger(n)) return null;
  return db.prepare('SELECT rule_id, path FROM metric_secret_finding WHERE id = ?').get(n) ?? null;
}

/**
 * A risk for the report: free text anonymised; a secret risk rebuilt from its
 * finding's rule and path (the stored text names the line and the masked
 * preview, FR-152).
 */
function reportRisk(db, contributors, r) {
  const base = {
    rank: r.rank,
    category: r.category,
    severity: r.severity,
    level: r.level ?? riskLevel(r.severity),
    targetKind: r.targetKind,
  };
  if (r.category === 'secret' || r.targetKind === 'secret') {
    const f = findingOf(db, r.targetRef);
    const info = f ? ruleInfo(f.rule_id) : null;
    const title = !f
      ? 'Committed secret'
      : info.provider
        ? `Committed ${info.ruleLabel} in ${f.path}`
        : `Possible secret (high entropy) in ${f.path}`;
    return { ...base, title, detail: 'Rotate it and remove it from the repository.', targetRef: f?.path ?? null };
  }
  return { ...base, title: contributors.text(r.title), detail: contributors.text(r.detail), targetRef: r.targetRef };
}

function countByLevel(risks) {
  const counts = { critical: 0, warning: 0, info: 0, total: risks.length };
  for (const r of risks) counts[r.level] = (counts[r.level] ?? 0) + 1;
  return counts;
}

// --- sections -----------------------------------------------------------------------------

function summarySection(ctx) {
  const { overview, snapshot } = ctx;
  const s = overview.summary;
  const sourceFiles = s.coverage.sourceFiles;
  const untested = s.coverage.untestedFiles;
  const tested = Math.max(0, sourceFiles - untested);
  return section('summary', true, null, {
    repoName: ctx.repoName,
    branch: snapshot?.branch ?? null,
    commitSha: ctx.commitSha,
    shortSha: ctx.commitSha.slice(0, 7),
    analysedAt: snapshot?.analysed_at ?? null,
    committedAt: snapshot?.committed_at ?? null,
    generatedAt: overview.generatedAt,
    files: s.files,
    loc: s.loc,
    sourceLoc: s.sourceLoc ?? null,
    testLoc: s.testLoc ?? null,
    languages: s.languages,
    contributors: s.contributors,
    activeContributors: s.activeContributors,
    automation: s.automation ?? 0,
    machineShare: s.machineShare ?? null,
    commits: s.commits,
    ageDays: s.ageDays,
    testedFiles: { sourceFiles, tested, untested, share: sourceFiles > 0 ? tested / sourceFiles : null, testFiles: s.coverage.testFiles },
    cycles: s.cycles,
  });
}

/** Whether the secret scan was off for this snapshot (or is off now). */
function secretScanOff(ctx) {
  if (ctx.secretScan === false) return true;
  const scanned = ctx.overview.subscores.some((s) => s.key === 'secrets' && s.status === 'analysed');
  return !scanned && stageReason(ctx.db, ctx.commitSha, 'deps_secrets') === null;
}

/**
 * DEPCK-004 (epic 47 FR-232): the Dependencies sub-score note, naming the
 * package versions not checked against the registry (they get the advisory
 * credit only, DEPCK-002); null when there are none.
 */
function registryNote(detail) {
  const n = Number(detail?.registry_not_checked ?? 0);
  if (!(n > 0)) return null;
  const direct = Number(detail?.registry_not_checked_direct) || 0;
  return `${plural(n, 'package')} not checked against the registry (${direct} direct)`;
}

/**
 * DEPCK-004 (epic 47 FR-233): the outdated list order. Direct dependencies
 * first, then runtime before dev, then most majors behind, then package name.
 */
function byOutdatedPriority(a, b) {
  return (
    Number(b.isDirect) - Number(a.isDirect) ||
    Number(a.isDev) - Number(b.isDev) ||
    (b.majorBehind ?? 0) - (a.majorBehind ?? 0) ||
    byString(a.package.toLowerCase(), b.package.toLowerCase())
  );
}

function healthSection(ctx) {
  const { overview } = ctx;
  const ownership = overview.ownershipRisks;
  const secretsOff = secretScanOff(ctx);
  const subscores = overview.subscores.map((s) => {
    // SCORE-003: a weight-0 sub-score is information only (neutral bar, no weight).
    const out = { key: s.key, label: s.label, status: s.status, score: s.score, weight: s.weight, tone: s.tone, informationOnly: s.informationOnly === true, reason: null };
    if (s.key === 'secrets' && s.status !== 'analysed' && secretsOff) {
      return { ...out, status: 'off', score: null, weight: null, tone: 'neutral', reason: 'The secret scan was off for this analysis.' };
    }
    if (s.key === 'ownership' && ownership && !ownership.counted) {
      return { ...out, status: 'off', score: null, weight: null, tone: 'neutral', reason: ownership.reason };
    }
    if (s.status !== 'analysed') return { ...out, reason: 'No data for this signal in this analysis.' };
    // XLAP-027: the quality sub-score's parts, Anti-patterns in place of smells.
    if (s.key === 'quality') return { ...out, parts: qualityPartRows(s.detail) };
    if (s.key === 'dependencies') {
      const note = registryNote(s.detail);
      return note ? { ...out, note } : out;
    }
    return out;
  });
  return section('health', true, null, {
    score: overview.healthScore,
    tone: overview.tone.tone,
    toneLabel: overview.tone.label,
    weightsVersion: overview.weightsVersion,
    provisional: overview.provisional,
    subscores,
    ownershipRisks: ownership ? { counted: ownership.counted, reason: ownership.reason } : null,
  });
}

function trendSection(ctx) {
  const health = getHealthTrend(ctx.db, ctx.commitSha);
  if (!health.hasTrend) return unavailable('trend', 'No previous analysis to compare with.');
  const risks = getRiskChanges(ctx.db, ctx.commitSha);
  const p = health.previous;
  return section('trend', true, null, {
    previous: { commitSha: p.commitSha, shortSha: p.shortSha, branch: p.branch, committedAt: p.committedAt, analysedAt: p.analysedAt, healthScore: p.healthScore },
    health: health.health,
    subscores: health.subscores,
    ownershipRisks: health.ownershipRisks,
    // DUPACC-006: methodology boundaries (formula or duplication algorithm); deltas across one are null.
    comparability: { ...health.comparability, excludedRisks: risks.comparability.excludedRisks },
    newRisks: risks.newRisks.map((r) => reportRisk(ctx.db, ctx.contributors, r)),
    resolvedRisks: risks.resolvedRisks.map((r) => reportRisk(ctx.db, ctx.contributors, r)),
    counts: risks.counts,
  });
}

function hotspotsSection(ctx) {
  const top = getTopHotspots(ctx.db, ctx.commitSha, { limit: ctx.hotspotLimit, treemapLimit: 1 });
  if (top.total === 0) {
    const history = stageReason(ctx.db, ctx.commitSha, 'extract_history');
    return unavailable('hotspots', history ? `No analysed history (${history}).` : 'No hotspots were ranked for this commit.');
  }
  return section('hotspots', true, null, {
    total: top.total,
    hotspots: top.hotspots.map((h) => ({
      rank: h.rank,
      path: h.path,
      modulePath: h.modulePath,
      language: h.language,
      loc: h.loc,
      score: h.score,
      churnCommits: h.churnCommits,
      complexitySum: h.complexitySum,
      busFactor: h.busFactor,
      topOwner: ctx.contributors.name(h.topOwnerName),
      reason: ctx.contributors.text(h.reason),
    })),
  });
}

function risksSection(ctx) {
  const all = getReportRisks(ctx.db, ctx.commitSha).risks;
  const shown = all.slice(0, ctx.riskLimit).map((r) => reportRisk(ctx.db, ctx.contributors, r));
  return section('risks', true, null, { total: all.length, counts: countByLevel(all), risks: shown });
}

/** TODO ages from blame (whole days to HEAD's commit time), without the TODO text. */
function todoAges(db, commitSha, headAt) {
  const rows = db
    .prepare(
      `SELECT c.authored_at AS authored_at
         FROM raw_todo td
         JOIN raw_tree_entry e ON e.blob_sha = td.blob_sha AND e.commit_sha = @commitSha
         JOIN raw_blob b ON b.blob_sha = td.blob_sha AND b.is_generated = 0
         LEFT JOIN raw_blame_range r
           ON r.blob_sha = e.blob_sha AND r.path = e.path
          AND td.line >= r.start_line AND td.line < r.start_line + r.line_count
         LEFT JOIN raw_commit c ON c.sha = r.commit_sha`,
    )
    .all({ commitSha });
  const byAge = { under30: 0, from30to180: 0, from180to365: 0, over365: 0 };
  let unknownAge = 0;
  let oldestDays = null;
  for (const r of rows) {
    if (!Number.isFinite(r.authored_at) || !Number.isFinite(headAt)) {
      unknownAge++;
      continue;
    }
    const days = Math.max(0, Math.floor((headAt - r.authored_at) / DAY));
    if (days < 30) byAge.under30++;
    else if (days < 180) byAge.from30to180++;
    else if (days < 365) byAge.from180to365++;
    else byAge.over365++;
    if (oldestDays === null || days > oldestDays) oldestDays = days;
  }
  return { count: rows.length, oldestDays, unknownAge, byAge };
}

/**
 * XLAP-027 (FR-212): the antipatterns part of the quality score, from the
 * stored quality detail: the scored (path, rule_id) pairs by highest severity
 * and the finding rows they come from. `scored: false` when the part was left
 * out (no rule × language for the repo's languages at `default`).
 */
function scoredAntipatterns(ctx) {
  const quality = (ctx.overview?.subscores ?? []).find((s) => s.key === 'quality' && s.status === 'analysed');
  const ap = quality?.detail?.antipatterns;
  const scored = ap !== null && typeof ap === 'object';
  const scoredBySeverity = { error: scored ? ap.error ?? 0 : 0, warning: scored ? ap.warning ?? 0 : 0 };
  return {
    scored,
    scoredPairs: scoredBySeverity.error + scoredBySeverity.warning,
    scoredBySeverity,
    findings: scored ? quality.detail.antipattern_findings ?? 0 : 0,
  };
}

function qualitySection(ctx) {
  const stats = getQualityStats(ctx.db, ctx.commitSha);
  if (!stats.available) return unavailable('quality', 'Code quality was not analysed for this commit.');
  const d = stats.duplication;
  return section('quality', true, null, {
    // XLAP-027: smells are listed (occurrences by severity) but not scored; the
    // score part is anti-patterns, each (path, rule_id) pair once at its highest severity.
    smells: { ...stats.smells, scored: false, note: SMELL_COUNTING_RULE },
    antipatterns: scoredAntipatterns(ctx),
    // DUPACC-006: the Code Quality coverage with its availability, completeness and test scope;
    // `available: false` (a legacy analysis) is rendered as unavailable, never as 0%.
    duplication: {
      available: d.available,
      incomplete: d.incomplete,
      reason: d.reason,
      // DUPHL-004: the counters behind "X of Y candidate matches checked" for an incomplete analysis.
      candidates: d.candidates,
      skipped: d.skipped,
      algorithmVersion: d.algorithmVersion,
      includesTests: d.includesTests,
      clusters: d.clusters,
      instances: d.instances,
      duplicatedLines: d.duplicatedLines,
      totalLines: d.totalLines,
      share: d.share,
    },
    deadCode: stats.deadCode,
    todos: todoAges(ctx.db, ctx.commitSha, ctx.snapshot?.committed_at ?? null),
    tests: { untestedFiles: stats.tests.untestedFiles, sourceFiles: stats.tests.sourceFiles, testFiles: stats.tests.testFiles },
  });
}

/**
 * XLAP-030 (FR-214): the anti-pattern findings the Code Quality panel shows,
 * read through antipatternQueries (so through the shared dismissal helper):
 * `warning` and `default` maturity only (never `audit`), not suppressed, not
 * dismissed, and a rule over its noise budget as one row. Counts by maturity,
 * severity and theme, then rules and file paths: no evidence, identifier
 * names, lines or fingerprints (FR-152).
 */
function antipatternsSection(ctx) {
  // Like the panel, always available: with no findings it is the empty state
  // ("Checked N functions against M rules. Nothing worth flagging.").
  const stats = getAntipatternStats(ctx.db, ctx.commitSha);
  const { findings } = getAntipatternFindings(ctx.db, ctx.commitSha, { limit: MAX_ANTIPATTERN_LIMIT });
  const rules = new Map();
  const paths = new Map();
  for (const f of findings) {
    const rule = rules.get(f.ruleId) ?? {
      ruleId: f.ruleId,
      message: f.message,
      theme: f.theme,
      severity: f.severity,
      maturity: f.maturity,
      count: 0,
      overNoiseBudget: false,
    };
    rule.count++;
    if (f.kind === 'noise_budget') rule.overNoiseBudget = true;
    rules.set(f.ruleId, rule);
    paths.set(f.path, (paths.get(f.path) ?? 0) + 1);
  }
  return section('antipatterns', true, null, {
    total: stats.total,
    byMaturity: { default: stats.byMaturity.default, warning: stats.byMaturity.warning },
    bySeverity: { error: stats.bySeverity.error ?? 0, warning: stats.bySeverity.warning ?? 0 },
    byTheme: stats.byTheme,
    reached: stats.reached,
    noiseBudgetRules: stats.noiseBudgetRules,
    dismissed: stats.dismissed,
    checked: stats.checked,
    // Rules in the order of their most consequential finding (the panel's order).
    byRule: [...rules.values()],
    pathCount: paths.size,
    paths: [...paths.entries()]
      .map(([path, count]) => ({ path, count }))
      .sort((a, b) => b.count - a.count || byString(a.path, b.path))
      .slice(0, DEFAULT_ANTIPATTERN_PATHS),
  });
}

function depsSection(ctx) {
  const rows = getDependencies(ctx.db, ctx.commitSha, { limit: 1_000_000 }).rows;
  // DEPFX-001 (epic 52 FR-257): lockfiles in test code left out of the check.
  const testLockfilesSkipped = countTestLockfiles(ctx.db, ctx.commitSha);
  if (rows.length === 0) {
    const stage = stageReason(ctx.db, ctx.commitSha, 'deps_secrets');
    const skipped = testLockfilesText(testLockfilesSkipped);
    return unavailable(
      'deps',
      stage ? `No dependencies analysed (${stage}).` : `No dependencies found (no supported lockfiles${skipped ? `; ${skipped}` : ''}).`,
    );
  }
  const limit = ctx.packageLimit;
  const pkg = (p) => ({ ecosystem: p.ecosystem, package: p.package, version: p.version });
  const vulnerableRows = rows.filter((p) => p.flags.includes('vulnerable'));
  const vulnerabilities = { packages: vulnerableRows.length, critical: 0, high: 0, moderate: 0, low: 0 };
  for (const p of vulnerableRows) if (SEVERITIES.includes(p.maxSeverity)) vulnerabilities[p.maxSeverity]++;
  const outdatedRows = rows.filter((p) => p.isOutdated === true).sort(byOutdatedPriority);
  const direct = rows.filter((p) => p.isDirect).length;
  return section('deps', true, null, {
    packages: { total: rows.length, direct, transitive: rows.length - direct, dev: rows.filter((p) => p.isDev).length },
    vulnerabilities,
    // DEPCK-004: package versions not checked for advisories, and not checked against the registry.
    notChecked: rows.filter((p) => p.flags.includes('not_checked')).length,
    registryNotChecked: rows.filter((p) => p.flags.includes('registry_not_checked')).length,
    testLockfilesSkipped,
    vulnerable: vulnerableRows.slice(0, limit).map((p) => ({ ...pkg(p), isDirect: p.isDirect, maxSeverity: p.maxSeverity, advisoryCount: p.advisoryCount })),
    outdated: {
      count: outdatedRows.length,
      majorBehind: rows.filter((p) => p.flags.includes('major_behind')).length,
      deprecated: rows.filter((p) => p.flags.includes('deprecated')).length,
      packages: outdatedRows.slice(0, limit).map((p) => ({ ...pkg(p), latestVersion: p.latestVersion, majorBehind: p.majorBehind })),
    },
    licenseFlags: rows
      .filter((p) => p.flags.includes('license_issue'))
      .slice(0, limit)
      .map((p) => ({ ...pkg(p), license: p.license, flag: p.licenseFlag })),
  });
}

function secretsSection(ctx) {
  if (ctx.secretScan === false) return unavailable('secrets', 'The secret scan is off. Turn it on in Settings and analyse again.');
  if (secretScanOff(ctx)) return unavailable('secrets', 'The secret scan was off for this analysis.');
  const stage = stageReason(ctx.db, ctx.commitSha, 'deps_secrets');
  if (stage) return unavailable('secrets', `Secrets were not scanned (${stage}).`);

  // QFP-007 (FR-255): counts cover active findings only; dismissed ones are
  // counted apart, by id (the preview never reaches this module).
  const dismissedIds = dismissedSecretFindingIds(ctx.db, ctx.commitSha);
  const rows = ctx.db
    .prepare('SELECT id, rule_id, path FROM metric_secret_finding WHERE commit_sha = ?')
    .all(ctx.commitSha)
    .filter((r) => !dismissedIds.has(r.id));
  const bySeverity = { critical: 0, warning: 0 };
  const rules = new Map();
  const paths = new Map();
  for (const r of rows) {
    const info = ruleInfo(r.rule_id);
    bySeverity[info.severity]++;
    const rule = rules.get(r.rule_id) ?? { ruleId: r.rule_id, ruleLabel: info.ruleLabel, severity: info.severity, count: 0 };
    rule.count++;
    rules.set(r.rule_id, rule);
    paths.set(r.path, (paths.get(r.path) ?? 0) + 1);
  }
  const order = { critical: 0, warning: 1 };
  return section('secrets', true, null, {
    total: rows.length,
    dismissed: dismissedIds.size,
    bySeverity,
    byRule: [...rules.values()].sort((a, b) => order[a.severity] - order[b.severity] || b.count - a.count || byString(a.ruleId, b.ruleId)),
    pathCount: paths.size,
    paths: [...paths.entries()]
      .map(([path, count]) => ({ path, count }))
      .sort((a, b) => b.count - a.count || byString(a.path, b.path))
      .slice(0, ctx.secretPathLimit),
  });
}

function architectureSection(ctx) {
  const diagram = getDiagram(ctx.db, ctx.commitSha, 'module_graph', null, { limit: ctx.architectureLimit });
  if (!diagram.available) return unavailable('architecture', diagram.reason ?? 'The module graph is not available.');
  const { shown, total, truncated, limit } = diagram.completeness;
  if (total === 0) return unavailable('architecture', 'No modules were found in this commit.');
  return section('architecture', true, null, {
    diagram,
    shownModules: shown,
    totalModules: total,
    limit,
    truncated,
    note: truncated ? `Showing the ${shown} largest of ${total} modules.` : null,
  });
}

/**
 * The AI narrative (FR-154, SHARE-006). Its text comes from the AI service
 * (stored per commit and section set), passed in as options.narrative:
 * `{ state: 'ready', narrative: { text, provider, model, createdAt, guardLogId } }`
 * makes it available, marked AI-written; any other state (`not-generated`,
 * `generating`, `unavailable`) leaves it unavailable with its reason, e.g. no
 * AI provider set up. Without options.narrative it is not generated yet.
 */
function narrativeSection(ctx, reason = NARRATIVE_REASON) {
  const input = ctx?.narrative ?? null;
  const n = input?.state === 'ready' ? input.narrative : null;
  if (n && typeof n.text === 'string' && n.text !== '') {
    return {
      ...section('narrative', true, null),
      state: 'ready',
      code: null,
      aiWritten: true,
      text: n.text,
      provider: n.provider ?? null,
      model: n.model ?? null,
      createdAt: n.createdAt ?? null,
      guarded: Number.isInteger(n.guardLogId),
    };
  }
  const why = input && typeof input.reason === 'string' && input.reason !== '' ? input.reason : reason;
  return {
    ...unavailable('narrative', why),
    state: input?.state ?? 'not-generated',
    code: input?.code ?? null,
    aiWritten: true,
    text: null,
    provider: null,
    model: null,
  };
}

const BUILDERS = Object.freeze({
  summary: summarySection,
  health: healthSection,
  trend: trendSection,
  hotspots: hotspotsSection,
  risks: risksSection,
  quality: qualitySection,
  antipatterns: antipatternsSection,
  deps: depsSection,
  secrets: secretsSection,
  architecture: architectureSection,
  narrative: narrativeSection,
});

// --- model --------------------------------------------------------------------------------

function positiveInt(value, fallback) {
  const n = Number(value);
  return value === undefined || value === null || !Number.isFinite(n) || n < 1 ? fallback : Math.floor(n);
}

function assemble({ commitSha, available, reason, repoName, branch, analysedAt, generatedAt, selected, includeNames, contributorCount, automationCount, built }) {
  const sections = {};
  for (const key of selected) sections[key] = built[key];
  return {
    version: REPORT_MODEL_VERSION,
    commitSha: commitSha ?? null,
    shortSha: typeof commitSha === 'string' ? commitSha.slice(0, 7) : null,
    available,
    reason: available ? null : reason,
    repo: { name: repoName ?? null, branch: branch ?? null },
    analysedAt: analysedAt ?? null,
    generatedAt: generatedAt ?? null,
    options: { sections: selected, includeNames },
    contributors: { hidden: !includeNames, count: contributorCount ?? 0, automation: automationCount ?? 0 },
    availability: REPORT_SECTION_KEYS.map((key) => ({
      key,
      label: REPORT_SECTION_LABELS[key],
      available: built[key].available,
      reason: built[key].reason,
      selected: selected.includes(key),
    })),
    sections,
  };
}

/**
 * A model with every section unavailable for `reason` (no repo open, no
 * database, or the commit not analysed).
 *
 * @param {string|null} commitSha
 * @param {string} [reason]
 * @param {{sections?: string[], includeNames?: boolean, repoName?: string|null}} [options]
 */
export function emptyReportModel(commitSha, reason = NO_REPO_REASON, options = {}) {
  const built = {};
  for (const key of REPORT_SECTION_KEYS) built[key] = key === 'narrative' ? narrativeSection(null, reason) : unavailable(key, reason);
  return assemble({
    commitSha,
    available: false,
    reason,
    repoName: options.repoName,
    selected: normaliseReportSections(options.sections, REPORT_SECTION_KEYS),
    includeNames: options.includeNames === true,
    built,
  });
}

/**
 * Builds the report model for `commitSha`.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {object} [options]
 * @param {string[]} [options.sections]       sections to include (default: all), kept in report order
 * @param {boolean} [options.includeNames]    real contributor names (default false: "Contributor A", ...)
 * @param {string|null} [options.repoName]
 * @param {'auto'|boolean} [options.ownershipRisksSetting]  the repo's single-owner risks setting (FR-150)
 * @param {boolean} [options.secretScan]      the app's secret scan setting (FR-060); false = off
 * @param {number} [options.architectureLimit] modules kept in the graph (largest first)
 * @param {number} [options.hotspotLimit]
 * @param {number} [options.riskLimit]
 * @param {number} [options.packageLimit]
 * @param {{state: string, code?: string|null, reason?: string|null, narrative?: object|null}|null} [options.narrative]
 *        the AI narrative for this commit and section choice (SHARE-006)
 */
export function buildReportModel(db, commitSha, options = {}) {
  const selected = normaliseReportSections(options.sections, REPORT_SECTION_KEYS);
  const includeNames = options.includeNames === true;
  const overview = getReportOverview(db, commitSha, { ownershipRisksSetting: options.ownershipRisksSetting ?? 'auto' });
  const snapshot = db.prepare('SELECT branch, committed_at, analysed_at FROM raw_snapshot WHERE commit_sha = ?').get(commitSha) ?? null;

  if (!overview.available) {
    const empty = emptyReportModel(commitSha, NOT_ANALYSED_REASON, { sections: selected, includeNames, repoName: options.repoName });
    return { ...empty, repo: { name: options.repoName ?? null, branch: snapshot?.branch ?? null }, analysedAt: snapshot?.analysed_at ?? null };
  }

  const ctx = {
    db,
    commitSha,
    overview,
    snapshot,
    repoName: options.repoName ?? null,
    secretScan: options.secretScan !== false,
    contributors: contributorMapper(db, includeNames),
    architectureLimit: positiveInt(options.architectureLimit, DEFAULT_ARCHITECTURE_MODULES),
    hotspotLimit: positiveInt(options.hotspotLimit, DEFAULT_REPORT_HOTSPOTS),
    riskLimit: positiveInt(options.riskLimit, DEFAULT_REPORT_RISKS),
    packageLimit: positiveInt(options.packageLimit, DEFAULT_REPORT_PACKAGES),
    secretPathLimit: DEFAULT_SECRET_PATHS,
    narrative: options.narrative ?? null,
  };

  const built = {};
  for (const key of REPORT_SECTION_KEYS) built[key] = BUILDERS[key](ctx);

  return assemble({
    commitSha,
    available: true,
    reason: null,
    repoName: ctx.repoName,
    branch: snapshot?.branch ?? null,
    analysedAt: snapshot?.analysed_at ?? null,
    generatedAt: overview.generatedAt,
    selected,
    includeNames,
    contributorCount: overview.summary?.contributors ?? 0,
    automationCount: overview.summary?.automation ?? 0,
    built,
  });
}
