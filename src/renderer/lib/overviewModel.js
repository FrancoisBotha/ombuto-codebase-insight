// Pure view-model for the Overview screen (epic 5 FR-030, FR-031, FR-033).
// Turns the overview:* IPC answers (src/main/queries/reportQueries.js) and the
// run model (src/renderer/lib/indexingModel.js) into the rows the view
// renders. No DOM, no IPC, no Vue (tests/unit/renderer/overviewModel.test.js).
import { languageColor, languageLabel } from './codeLanguage.js';
import { HISTORY_UNAVAILABLE } from './historyModel.js';
import { TEST_RATIO_LABEL } from '../../shared/report/testMappingText.js';
import { parseSecurityRef } from '../../shared/report/securityRef.js';
import { qualityPartRows, partRowsText } from '../../shared/report/qualityParts.js';
import { INFORMATION_ONLY_LABEL, isInformationOnly } from '../../shared/report/scoreTone.js';
import { duplicationIncompleteText, duplicationShareText, isDuplicationLowerBound } from '../../shared/report/duplicationText.js';
import { SOURCE_LANGUAGES } from '../../worker/transform/testMapping.js';

/** Label for signals the analysis does not produce yet (FR-030). */
export const NOT_ANALYSED = 'Not analysed';

const DASH = '—';
const DAYS_PER_MONTH = 365.25 / 12;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const num = (v) => Number(v).toLocaleString();
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** Days → "4y 2m", "7m" or "12d"; null when unknown. */
export function formatRepoAge(days) {
  if (!isNum(days)) return null;
  if (days < 30) return `${Math.max(0, Math.round(days))}d`;
  const months = Math.round(days / DAYS_PER_MONTH);
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y === 0) return `${m}m`;
  return m === 0 ? `${y}y` : `${y}y ${m}m`;
}

/** Seconds since epoch → "Aug 2022" (UTC); null when unknown. */
function monthYear(seconds) {
  if (!isNum(seconds)) return null;
  const d = new Date(seconds * 1000);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Language bar segments, largest first: { key, name, pct, w, c }. */
export function languageSegments(languages) {
  if (!Array.isArray(languages)) return [];
  return languages
    .filter((l) => l.loc > 0)
    .map((l, i) => {
      const p = Math.round((l.share ?? 0) * 1000) / 10;
      return { key: l.language ?? `other-${i}`, name: languageLabel(l.language), pct: `${p}%`, w: `${p}%`, c: languageColor(l.language, i) };
    });
}

/**
 * Overview language bar (SCORE-007, epic 50 FR-247): code languages only
 * (SOURCE_LANGUAGES, the languages fileRole counts as source), so json
 * fixtures, yaml or markdown never show as a language. Shares are
 * recomputed over the kept languages; largest first.
 */
export function codeLanguageSegments(languages) {
  if (!Array.isArray(languages)) return [];
  const code = languages.filter((l) => SOURCE_LANGUAGES.includes(l.language) && l.loc > 0);
  const total = code.reduce((n, l) => n + l.loc, 0);
  return languageSegments(code
    .map((l) => ({ ...l, share: total > 0 ? l.loc / total : 0 }))
    .sort((a, b) => b.loc - a.loc));
}

/** Neutral colour of the Overview's grouped "Other" language segment. */
export const OTHER_LANGUAGE_COLOR = 'var(--om-gray-400)';

/**
 * Overview-only (OVHS-009): merges segments whose displayed share is below
 * `minPct` into one grey "Other" segment, last, whose `title` lists each
 * hidden language and its share. Visible segments are returned unchanged and
 * in order. No Other when nothing is below `minPct`; when everything is,
 * the segments are returned as-is rather than a lone Other.
 * Repository Settings uses languageSegments directly and lists every language.
 */
export function groupSmallLanguages(segments, minPct = 1) {
  if (!Array.isArray(segments)) return [];
  const share = (s) => Number.parseFloat(s.pct) || 0;
  const small = segments.filter((s) => share(s) < minPct);
  if (small.length === 0 || small.length === segments.length) return segments;
  const p = Math.round(small.reduce((n, s) => n + share(s), 0) * 10) / 10;
  return [
    ...segments.filter((s) => share(s) >= minPct),
    { key: '__other__', name: 'Other', pct: `${p}%`, w: `${p}%`, c: OTHER_LANGUAGE_COLOR, title: small.map((s) => `${s.name} ${s.pct}`).join(', ') },
  ];
}

/**
 * The summary strip cells after the language bar: Lines (lines of code of
 * source and test files, the split in `tip`, SCORE-007), Contributors
 * (human identities), Machine-authored (AUTHID-011: the repository's
 * machine-authored share, see machineCell), Age, Commits (real), Coverage (epic 7 FR-048: the test:source file ratio and
 * the untested source files from the snapshot; "Not analysed" without source
 * files or before CQUAL-006 wrote the counts. File counts, not line coverage)
 * and Cycles: the
 * commit's import-cycle count (epic 6 FR-041) when the summary carries it and
 * the structure signal was analysed (`structureAnalysed` false = Transform
 * wrote no module graph, so 0 would be misleading).
 * Each cell names its glossary id (`metric`, `value` for the tooltip) and,
 * where the sub-line is a metric of its own, `subMetric` (HELP-004).
 * @param {object} summary
 * @param {{structureAnalysed?: boolean}} [options]
 */
export function summaryCells(summary, { structureAnalysed } = {}) {
  const s = summary ?? {};
  const cycles = isNum(s.cycles) && structureAnalysed !== false
    ? { v: num(s.cycles), sub: s.cycles === 0 ? 'no import cycles' : `import ${s.cycles === 1 ? 'cycle' : 'cycles'} between modules` }
    : { v: NOT_ANALYSED, sub: '', na: true };
  const history = isNum(s.commits) && s.commits > 0;
  const noHistory = { v: DASH, sub: HISTORY_UNAVAILABLE };
  const age = formatRepoAge(s.ageDays);
  const since = monthYear(s.firstCommitAt);
  return [
    { k: 'Lines', metric: 'lines_of_code', value: isNum(s.loc) ? s.loc : null, v: isNum(s.loc) ? num(s.loc) : DASH, sub: isNum(s.files) ? `${num(s.files)} files` : '', subMetric: isNum(s.files) ? 'file_count' : null, tip: codeSplitTip(s) },
    { k: 'Contributors', metric: 'contributors', value: history ? s.contributors ?? 0 : null, ...(history ? { v: num(s.contributors ?? 0), sub: `${num(s.activeContributors ?? 0)} active · 90d` } : noHistory) },
    { k: 'Machine-authored', metric: 'machine_authored', ...machineCell(s, history) },
    { k: 'Age', metric: 'repo_age', value: null, ...(history && age ? { v: age, sub: since ? `since ${since}` : '' } : noHistory) },
    { k: 'Commits', metric: 'commit_count', value: history ? s.commits : null, ...(history ? { v: num(s.commits), sub: 'reachable from HEAD' } : noHistory) },
    { k: TEST_RATIO_LABEL, metric: 'test_to_source_ratio', value: null, ...coverageCell(s.coverage) },
    { k: 'Cycles', metric: 'import_cycles', value: cycles.na ? null : s.cycles, ...cycles },
  ];
}

/**
 * The Lines cell's tooltip note (SCORE-007, epic 50 FR-247): lines of code
 * count source and test files only; the note gives the two figures. Empty
 * when the summary has no split (an older main process).
 */
function codeSplitTip(s) {
  if (!isNum(s.sourceLoc) || !isNum(s.testLoc)) return '';
  return `Source ${num(s.sourceLoc)} · Test ${num(s.testLoc)} lines of code (lockfiles, docs, config and data are not counted)`;
}

/**
 * The Machine-authored cell (AUTHID-011, epic 46 FR-229): the share of the
 * blamed source-file lines last written by a bot or AI agent
 * (summary.machineShare, reportQueries.js), with the bot and agent identity
 * count below. "—" without blame; "History unavailable" without history.
 */
function machineCell(s, history) {
  if (!history) return { value: null, v: DASH, sub: HISTORY_UNAVAILABLE };
  const n = isNum(s.automation) ? s.automation : 0;
  const sub = n > 0 ? `${num(n)} bot / agent ${n === 1 ? 'identity' : 'identities'}` : 'of blamed source lines';
  if (!isNum(s.machineShare)) return { value: null, v: DASH, sub: 'needs blame' };
  return { value: s.machineShare, v: `${Math.round(s.machineShare * 100)}%`, sub };
}

function coverageCell(c) {
  if (!c || !isNum(c.testToSourceRatio) || !isNum(c.untestedFiles) || !(c.sourceFiles > 0)) return { v: NOT_ANALYSED, sub: '', na: true };
  const n = c.untestedFiles;
  return { value: c.testToSourceRatio, v: c.testToSourceRatio.toFixed(2), subMetric: 'untested_files', sub: `${num(n)} without a mapped test` };
}

/** OVHS-007 (FR-150): the ownership sub-score row when single-owner risks are not counted. */
export const OWNERSHIP_OFF = 'Off for this repo';
const OWNERSHIP_KEY = 'ownership';

/** True when the overview's snapshot did not count single-owner files as risks (report_snapshot.ownership_risks = 0). */
export const ownershipRisksOff = (overview) => overview?.ownershipRisks?.counted === false;

/** Key Risks without the single-owner (ownership) risks when they are not counted (OVHS-007). */
export function visibleRisks(risks, { ownershipOff = false } = {}) {
  const list = Array.isArray(risks) ? risks : [];
  return ownershipOff ? list.filter((r) => r?.category !== OWNERSHIP_KEY) : list;
}

const TONE_FG = Object.freeze({
  green: 'var(--om-success)', yellow: 'var(--om-warning)', red: 'var(--om-danger)', neutral: 'var(--om-text-muted)',
});

/**
 * Screens a sub-score bar opens ({ id, extra } for insightStore.go()). The
 * dependency sub-score (epic 8 FR-055) opens Dependencies, unfiltered; the
 * secret sub-score (epic 9 FR-060) opens the Dependencies screen's Secrets
 * tab (state key `depTab`).
 */
const SUBSCORE_LINKS = Object.freeze({
  dependencies: Object.freeze({ id: 'deps', extra: Object.freeze({ depFilter: 'all', depQ: '' }) }),
  secrets: Object.freeze({ id: 'deps', extra: Object.freeze({ depTab: 'secrets' }) }),
});

const DEPENDENCIES_KEY = 'dependencies';

/**
 * DEPCK-005 (epic 47 FR-232): the dependency sub-score tooltip's note when
 * some packages were not checked against the registry (the sub-score detail's
 * registry_not_checked, DEPCK-002); '' when none were.
 */
function registryNote(detail) {
  const n = Number(detail?.registry_not_checked ?? 0);
  if (!(n > 0)) return '';
  const direct = Number(detail?.registry_not_checked_direct) || 0;
  return `${num(n)} ${n === 1 ? 'package' : 'packages'} not checked against the registry${direct > 0 ? ` (${num(direct)} direct)` : ''}: their outdated, licence and deprecation credit is not counted`;
}

const QUALITY_KEY = 'quality';

/**
 * DUPHL-005 (epic 49 FR-242): the quality sub-score tooltip's note when its
 * duplication part came from an incomplete analysis (detail.duplication
 * lower_bound, DUPHL-004): "Duplicated lines: at least N%." and the shared
 * reason sentence (duplicationText.js); '' for a complete analysis.
 */
function duplicationNote(detail) {
  const d = detail?.duplication;
  if (!d || !(d.lower_bound === true || isDuplicationLowerBound(d))) return '';
  const share = isNum(d.share) ? `Duplicated lines: ${duplicationShareText({ ...d, incomplete: true }, `${(d.share * 100).toFixed(1)}%`)}. ` : '';
  return `${share}${duplicationIncompleteText(d)}`;
}

/**
 * Sub-score bars: { key, label, metric, value, analysed, v, w, fg, link, note }
 * (`metric` the glossary id subscore_<key>, HELP-004); not-analysed rows
 * say so (a dependency sub-score with every package not_checked is not
 * written, so it shows Not analysed, never 100; likewise the secret
 * sub-score when the secret scan was off). `link` is null for bars that
 * open nothing. The analysed quality row also carries `parts` (shared
 * qualityParts.js rows from its detail) and `partsText`, the breakdown
 * with Anti-patterns in place of smells (XLAP-027); [] / '' on other rows.
 *
 * An analysed weight-0 sub-score (churn concentration, SCORE-003) is
 * information only: `informationOnly` true, `infoLabel` "Information only"
 * (otherwise ''), and its value and bar in the neutral tone whatever its score.
 *
 * `ownershipOff` (OVHS-007, FR-150: single-owner risks not counted for the
 * snapshot, overview.ownershipRisks.counted false) turns the ownership row
 * into "Off for this repo" (`off: true`) with `repoSettings: true`: its link
 * opens Repository Settings.
 * @param {Array<object>} subscores
 * @param {{ownershipOff?: boolean}} [options]
 */
export function subscoreRows(subscores, { ownershipOff = false } = {}) {
  if (!Array.isArray(subscores)) return [];
  return subscores.map((s) => {
    if (ownershipOff && s.key === OWNERSHIP_KEY) {
      return {
        key: s.key, label: s.label ?? s.key, analysed: false, off: true, v: OWNERSHIP_OFF, w: '0%', fg: TONE_FG.neutral,
        link: null, repoSettings: true,
      };
    }
    const analysed = s.status === 'analysed' && isNum(s.score);
    const informationOnly = analysed && isInformationOnly(s);
    const link = SUBSCORE_LINKS[s.key];
    const parts = analysed && s.key === 'quality' ? qualityPartRows(s.detail) : [];
    return {
      // DEPCK-005: the tooltip note (MetricTip `note`), '' when there is none.
      note: s.key === DEPENDENCIES_KEY ? registryNote(s.detail) : s.key === QUALITY_KEY ? duplicationNote(s.detail) : '',
      key: s.key,
      label: s.label ?? s.key,
      metric: `subscore_${s.key}`,
      value: analysed ? s.score : null,
      analysed,
      v: analysed ? String(Math.round(s.score)) : NOT_ANALYSED,
      w: analysed ? `${Math.max(0, Math.min(100, s.score))}%` : '0%',
      fg: informationOnly ? TONE_FG.neutral : TONE_FG[s.tone] ?? TONE_FG.neutral,
      // SCORE-003: a weight-0 sub-score is shown, not scored.
      informationOnly,
      infoLabel: informationOnly ? INFORMATION_ONLY_LABEL : '',
      link: link ? { id: link.id, extra: { ...link.extra } } : null,
      // XLAP-027: the quality sub-score's breakdown, Anti-patterns in place of smells.
      parts,
      partsText: partRowsText(parts),
    };
  });
}

/** "lodash@4.17.20" → "lodash", "@scope/pkg@1.0.0" → "@scope/pkg", "left-pad" → "left-pad". */
function packageName(ref) {
  const s = String(ref ?? '');
  const i = s.lastIndexOf('@');
  return i > 0 ? s.slice(0, i) : s;
}

/** Dependencies filter pill for a dependency risk, from its title (providers.js titles). */
function dependencyFilter(title) {
  const t = String(title ?? '');
  if (/deprecated/i.test(t)) return 'deprecated';
  if (/licen[cs]e/i.test(t)) return 'license';
  return 'vuln';
}

/**
 * Health score tooltip: provisional label (FR-030), the formula's
 * weights_version and, when single-owner risks are off (OVHS-007), that the
 * ownership sub-score is not counted.
 */
export function scoreTooltip(overview) {
  const version = overview?.weightsVersion ?? 'unknown';
  const head = overview?.provisional === false ? 'Health score' : 'Provisional health score — the weights are not final';
  const tip = `${head} · weights_version ${version} · sub-scores marked Not analysed are excluded`;
  return ownershipRisksOff(overview)
    ? `${tip} · Ownership / bus factor is not counted: single-owner risks are off for this repo (Repository Settings)`
    : tip;
}

/**
 * Deep link for a Key Risk: { id, extra } for insightStore.go(). File targets
 * open Files (complexity) or Hotspots (ownership: Ownership metric; others:
 * the default ranking) with that path selected; quality risks open Code
 * Quality on the matching tab. Import-cycle risks (epic 6,
 * target kind 'cycle') open the Architecture module graph with cycles shown.
 * Package risks open Dependencies searched for the package. Secret risks
 * (epic 9, target kind 'secret', target_ref the finding id) open the
 * Dependencies screen's Secrets tab with that finding selected (`secretSel`).
 * Security risks (epic 29, target kind 'security_finding') open Files at the
 * finding's lines; the link carries `lines` for store.openFileAt.
 */
export function riskLink(risk) {
  const ref = risk?.targetRef ?? null;
  switch (risk?.targetKind) {
    case 'file':
      // Quality risks (epic 7 FR-048): untested hotspots open the Tests tab,
      // large duplication clusters the Duplication tab.
      if (risk.category === 'quality') return { id: 'quality', extra: { qtab: /^untested/i.test(risk.title ?? '') ? 'tests' : 'dup', sel: ref } };
      if (risk.category === 'complexity') return { id: 'file', extra: { fsel: ref, sel: ref, ftab: 'metrics' } };
      if (risk.category === 'ownership') return { id: 'hotspots', extra: { sel: ref, metric: 'own', explain: 'idle' } };
      return { id: 'hotspots', extra: { sel: ref, explain: 'idle' } };
    case 'module':
      return { id: 'architecture', extra: { node: ref, arch: 'module' } };
    case 'cycle':
      return { id: 'architecture', extra: { arch: 'module', cycles: true } };
    case 'package':
      // Dependency risks (epic 8 FR-055, target_ref package@version): the
      // package name in the search, the matching filter pill.
      if (risk.category === 'dependency') return { id: 'deps', extra: { depQ: packageName(ref), depFilter: dependencyFilter(risk.title) } };
      return { id: 'deps', extra: { depQ: ref } };
    case 'secret':
      return { id: 'deps', extra: { depTab: 'secrets', secretSel: ref } };
    case 'security_finding': {
      // Security risks (epic 29, SECF-009, target_ref path:start-end) open
      // Files at the finding's lines: `lines` tells the view to go through
      // store.openFileAt (a fresh highlight key per click).
      const at = parseSecurityRef(ref);
      const p = at?.path ?? ref;
      const link = { id: 'file', extra: { fsel: p, sel: p, ftab: 'metrics' } };
      return at ? { ...link, lines: at } : link;
    }
    default:
      return { id: 'hotspots', extra: {} };
  }
}

/** "2 critical · 3 warning · 1 info" over the risks' shared severity levels. */
export function riskCounts(risks) {
  const n = { critical: 0, warning: 0, info: 0 };
  for (const r of risks ?? []) if (r.level in n) n[r.level] += 1;
  return `${n.critical} critical · ${n.warning} warning · ${n.info} info`;
}

const FINISHED = new Set(['done', 'skipped', 'failed']);

/** FR-033: { running, ready, total } — stages finished out of the run's stages. */
export function signalsReady(run) {
  const stages = run?.stages ?? [];
  return {
    running: run?.status === 'running',
    ready: stages.filter((s) => FINISHED.has(s.status)).length,
    total: stages.length,
  };
}

/** "src/core/engine.js" → { name: 'engine.js', dir: 'src/core' }. */
export function splitPath(p) {
  const s = String(p ?? '');
  const i = s.lastIndexOf('/');
  return i < 0 ? { name: s, dir: '' } : { name: s.slice(i + 1), dir: s.slice(0, i) };
}
