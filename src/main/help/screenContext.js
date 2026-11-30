// Screen context builders (epic 21 HELP-007, NFR-042). For the help chatbot,
// main builds a short, bounded plain-text summary of what a screen is showing
// right now. It reads the same query modules the screen uses
// (src/main/queries/*), never the DOM, and includes only data the screen
// already shows.
//
// The renderer sends a small plain descriptor: { screen, selection?, tab?,
// filters? } (screen: a SCREEN_IDS id; selection: the selected file or
// module path; tab: the screen's tab key; filters: scalar filter values such
// as the Hotspots metric or period). buildScreenContext answers
// { screen, text, facts, truncated }:
//   text       the summary: a title, then sections of header lines and
//              "- " data rows (top N rows, most important first);
//   facts      headline values as a flat object of scalars (commit, score, …);
//   truncated  true when rows were left out to stay within the budget.
//
// The text is at most SCREEN_CONTEXT_MAX_TOKENS estimated tokens (the
// retrieval estimate, about four characters per token). It is cut at whole
// lines, never mid-row; a final "(… N more rows not shown)" line says how
// many were left out. Welcome (no repo data) and Ask / Diagrams (whose content
// is not read from the query modules) return an empty context. Settings needs
// no repo: its context describes the "Local LLM only" switch (epic 43
// LOCLLM-003) and, when the caller passes options.localLlmOnly, its state.
// Building a context never sends anything anywhere.
import { estimateTokens } from '../ai/retrieval.js';
import { getReportOverview, getReportRisks, getTopHotspots } from '../queries/reportQueries.js';
import { getHotspots, getFileHistory } from '../queries/historyQueries.js';
import { getComplexity, getFileMetrics } from '../queries/complexityQueries.js';
import { getInventory } from '../queries/inventoryQueries.js';
import { getModuleGraph } from '../queries/moduleQueries.js';
import { getQualityStats, getDuplication, getDeadCode, getSmells, getDocsTodos, getUntestedFiles } from '../queries/qualityQueries.js';
import { getDependencySummary, getDependencies } from '../queries/dependencyQueries.js';
import { getSecretFindings } from '../queries/secretQueries.js';
import { getAntipatternStats } from '../queries/antipatternQueries.js';
import { getCommitStats, getCommitInsights, getCommitList } from '../queries/commitHistoryQueries.js';
import { getRunStatus } from '../queries/repoQueries.js';
import { getPartialParseCount } from '../queries/parseQueries.js';
import { SMELL_SECTION_NOTE, INLINE_TESTS_RULE, INLINE_TESTS_TAG } from '../../shared/help/qualityRules.js';
import { keyRisksRuleText } from '../../shared/help/assumptionsHelp.js';
import { qualityPartRows, partRowsText } from '../../shared/report/qualityParts.js';
import { duplicationIncompleteText, duplicationShareText, isDuplicationLowerBound } from '../../shared/report/duplicationText.js';
import { antipatternCheckedText } from '../../shared/report/antipatternText.js';

/** NFR-042: the most estimated tokens a screen summary may take. */
export const SCREEN_CONTEXT_MAX_TOKENS = 2000;

/** Rows per list, matching what each screen shows first. */
export const CONTEXT_LIMITS = Object.freeze({
  overviewRisks: 10,
  overviewHotspots: 6, // OverviewView TOP_LIMIT
  hotspots: 10,
  functions: 50,
  modules: 10,
  largestFiles: 10,
  folders: 10,
  languages: 8,
  qualityRows: 20,
  dependencies: 30,
  secrets: 20,
  commits: 15,
  fileFunctions: 25,
  fileCommits: 5,
});

const TITLES = Object.freeze({
  overview: 'Overview',
  report: 'Share Report',
  indexing: 'Analysis Pipeline',
  inventory: 'Size & Inventory',
  architecture: 'Architecture',
  complexity: 'Complexity',
  quality: 'Code Quality',
  deps: 'Dependencies',
  hotspots: 'Hotspots',
  history: 'Commit History',
  file: 'Files (file view)',
  settings: 'Settings',
});

const MAX_TEXT = 500; // longest string kept from the descriptor

// --- formatting ------------------------------------------------------------------------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const fmt = (v, digits = 1) => (isNum(v) ? String(Math.round(v * 10 ** digits) / 10 ** digits) : 'n/a');
const pct = (share) => (isNum(share) ? `${Math.round(share * 100)}%` : 'n/a');
const day = (seconds) => (isNum(seconds) ? new Date(seconds * 1000).toISOString().slice(0, 10) : 'n/a');
const oneLine = (s, max = 160) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const orNa = (v) => (v === null || v === undefined || v === '' ? 'n/a' : v);

// --- descriptor ------------------------------------------------------------------------

const cleanString = (v) => (typeof v === 'string' && v.trim() !== '' ? v.slice(0, MAX_TEXT) : null);

/**
 * The renderer's descriptor as a plain { screen, selection, tab, filters }:
 * strings only for screen / tab, a path string for selection (or an object's
 * `path`), and only scalar filter values. Null when it is not an object with a
 * screen string.
 *
 * @param {unknown} d
 * @returns {{screen: string, selection: string|null, tab: string|null, filters: Record<string, string|number|boolean|null>}|null}
 */
export function normaliseDescriptor(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
  const screen = cleanString(d.screen);
  if (!screen) return null;
  const sel = d.selection;
  const selection = cleanString(sel) ?? (sel && typeof sel === 'object' ? cleanString(sel.path) : null);
  const filters = {};
  if (d.filters && typeof d.filters === 'object' && !Array.isArray(d.filters)) {
    for (const [k, v] of Object.entries(d.filters)) {
      if (typeof v === 'string') filters[k] = v.slice(0, MAX_TEXT);
      else if (v === null || typeof v === 'boolean' || isNum(v)) filters[k] = v;
    }
  }
  return { screen, selection, tab: cleanString(d.tab), filters };
}

/** The context of a screen with nothing to summarise. */
export function emptyScreenContext(screen) {
  return { screen: typeof screen === 'string' ? screen : null, text: '', facts: {}, truncated: false };
}

// --- rendering under the budget -----------------------------------------------------------

/**
 * Joins the title and blocks into text of at most `maxTokens` estimated
 * tokens, adding whole lines in order (a block's heading and header lines,
 * then its rows) and stopping at the first line that does not fit.
 *
 * @param {string} title
 * @param {Array<{heading?: string|null, lines?: string[], rows?: string[]}>} blocks
 * @param {number} maxTokens
 */
function render(title, blocks, maxTokens) {
  const budget = maxTokens * 4; // estimateTokens(text) <= maxTokens  ⇔  text.length <= 4 * maxTokens
  const totalRows = blocks.reduce((n, b) => n + (b.rows?.length ?? 0), 0);
  const note = (n) => `(… ${n} more row${n === 1 ? '' : 's'} not shown)`;
  const reserve = note(totalRows).length + 1;
  const out = [];
  let used = 0;
  let rowsKept = 0;
  let truncated = false;
  const push = (line, room) => {
    const cost = line.length + (out.length ? 1 : 0);
    if (used + cost > room) return false;
    out.push(line);
    used += cost;
    return true;
  };

  if (!push(`Screen: ${title}`, budget)) return { text: '', truncated: true };
  outer: for (const b of blocks) {
    const header = [...(b.heading ? ['', `## ${b.heading}`] : []), ...(b.lines ?? [])];
    for (const line of header) {
      if (!push(line, budget - reserve)) {
        truncated = true;
        break outer;
      }
    }
    for (const row of b.rows ?? []) {
      if (!push(row, budget - reserve)) {
        truncated = true;
        break outer;
      }
      rowsKept++;
    }
  }
  if (truncated) push(note(totalRows - rowsKept), budget);
  const text = out.join('\n');
  return { text, truncated };
}

// --- builders ------------------------------------------------------------------------------
// Each takes (db, commitSha, descriptor, options) and returns { facts, blocks }
// or null (nothing to summarise: an empty context).

function reportBuilder(db, sha) {
  const o = getReportOverview(db, sha);
  if (!o.available) {
    return { facts: { commitSha: sha, available: false }, blocks: [{ lines: ['The report has not been generated for this commit yet.'] }] };
  }
  const s = o.summary;
  const facts = {
    commitSha: sha,
    available: true,
    healthScore: o.healthScore,
    healthLabel: o.tone?.label ?? null,
    provisional: o.provisional === true,
    files: s.files,
    loc: s.loc,
    contributors: s.contributors,
    commits: s.commits,
  };
  const languages = s.languages
    .slice(0, CONTEXT_LIMITS.languages)
    .map((l) => `${l.language} ${pct(l.share)}`)
    .join(', ');
  const summary = {
    heading: 'Summary',
    lines: [
      `Health score: ${o.healthScore}/100${o.tone?.label ? ` (${o.tone.label})` : ''}${o.provisional ? ', provisional weights' : ''}`,
      // SCORE-008 (epic 50 FR-247): lines of code are source and test files only.
      `Files ${s.files}, lines of code ${s.loc}${isNum(s.sourceLoc) && isNum(s.testLoc) ? ` (source ${s.sourceLoc}, test ${s.testLoc})` : ''}, contributors ${s.contributors} (${orNa(s.activeContributors)} active), commits ${s.commits}, age ${orNa(s.ageDays)} days, import cycles ${s.cycles}`,
      // AUTHID-012 (epic 46): contributors are human identities; bots and
      // agents are counted apart, and the machine-authored share is reported,
      // not scored.
      `Contributors are human identities (records of one person merged; bots and AI agents left out). Automation: ${orNa(s.automation)} bot or agent identities. Machine-authored: ${pct(s.machineShare)} of blamed source lines (reported, not scored)`,
      ...(languages ? [`Languages: ${languages}`] : []),
      `Tests: ${s.coverage.testFiles} test files for ${s.coverage.sourceFiles} source files, ${s.coverage.untestedFiles} source files without a mapped test (by naming or import convention, not line coverage)`,
    ],
  };
  // HELP-014: only scored sub-scores are sent. The embedded 3B model read an
  // unscored row ("not analysed") as the lowest score, and still did when the
  // unscored names were moved to a separate closing line (checked end to end,
  // docs/ScratchPad/help-014-small-model/), so unscored ones are left out.
  // SCORE-008 (epic 50 FR-245): a weight-0 sub-score (churn concentration) is
  // information only, so it is not listed with the scored ones ("lower is
  // worse" does not hold for it) but named on its own line.
  const analysed = o.subscores.filter((x) => x.status === 'analysed');
  const scored = analysed.filter((x) => !x.informationOnly);
  const infoOnly = analysed.filter((x) => x.informationOnly);
  const subscores = {
    heading: 'Sub-scores',
    lines: [
      scored.length ? 'Each is out of 100; lower is worse.' : 'No sub-score has been scored yet.',
      ...(infoOnly.length
        ? [`Information only (not part of the health score): ${infoOnly.map((x) => `${x.label} ${fmt(x.score, 0)}/100`).join(', ')}`]
        : []),
    ],
    rows: scored.map((x) => `- ${x.label}: ${fmt(x.score, 0)}/100`),
  };
  // XLAP-027: the quality sub-score's scored parts (Anti-patterns in place of
  // smells); parts left out are not sent (HELP-014).
  const qualityParts = partRowsText(qualityPartRows(scored.find((x) => x.key === 'quality')?.detail), { analysedOnly: true });
  if (qualityParts) subscores.lines.push(`Quality parts (out of 100): ${qualityParts}. Smells are not scored.`);
  const { risks } = getReportRisks(db, sha, { limit: CONTEXT_LIMITS.overviewRisks });
  // KRISK-004: how the list is chosen and ordered, worded once in the
  // assumption register (the same text as Help's Assumptions & scoring).
  const riskBlock = {
    heading: 'Key risks',
    lines: [`How Key Risks are chosen: ${keyRisksRuleText()}`, ...(risks.length ? [] : ['No risks found.'])],
    rows: risks.map((r) => `- [${r.level}] ${oneLine(r.title)}${r.detail ? `: ${oneLine(r.detail)}` : ''}`),
  };
  const { hotspots, total } = getTopHotspots(db, sha, { limit: CONTEXT_LIMITS.overviewHotspots, treemapLimit: 1 });
  const hotBlock = {
    heading: 'Top hotspots',
    // SCORE-008 (epic 50 FR-248): the stored ranking holds source files with a score above 0.
    lines: [`${total} ranked source files (score above 0)`],
    rows: hotspots.map(
      (h) =>
        `- ${h.rank}. ${h.path}: score ${fmt(h.score, 2)}, churn ${orNa(h.churnCommits)} commits, complexity ${orNa(h.complexitySum)}, bus factor ${orNa(h.busFactor)}, owner ${orNa(h.topOwnerName)}`,
    ),
  };
  return { facts, blocks: [summary, subscores, riskBlock, hotBlock] };
}

function hotspotRow(f, metric) {
  const owner = f.topOwnerName ? `${f.topOwnerName}${isNum(f.topOwnerShare) ? ` (${pct(f.topOwnerShare)})` : ''}` : 'n/a';
  return `${f.path}: ${metric} ${fmt(f.metrics?.[metric], 2)}, churn ${orNa(f.churnCommits)} commits, complexity ${orNa(f.complexitySum)}, bus factor ${orNa(f.busFactor)}, owner ${owner}`;
}

function hotspotsBuilder(db, sha, d) {
  const since = isNum(d.filters.since) ? d.filters.since : undefined;
  // SCORE-008 (epic 50 FR-248): the screen's "Include test files" toggle.
  const h = getHotspots(db, sha, { metric: d.filters.metric ?? undefined, since, includeTests: d.filters.includeTests === true });
  const scope = h.includeTests ? 'source and test files' : 'source files';
  const facts = {
    commitSha: sha,
    metric: h.metric,
    includeTests: h.includeTests === true,
    rankingSource: h.rankingSource,
    historyAvailable: h.historyAvailable,
    rankedFiles: h.files.length,
    since: h.since,
  };
  const blocks = [];
  const selected = d.selection ? h.files.find((f) => f.path === d.selection) : null;
  if (selected) {
    facts.selection = selected.path;
    blocks.push({
      heading: 'Inspector',
      lines: [
        `Selected file: ${selected.path}, rank ${selected.rank} of ${h.files.length}`,
        `${hotspotRow(selected, h.metric)}, code age ${orNa(selected.codeAgeDays)} days, fix commits ${orNa(selected.fixCommits)}, lines ${orNa(selected.lines)}`,
        ...(selected.reason ? [`Reason: ${oneLine(selected.reason)}`] : []),
      ],
    });
  }
  blocks.push({
    heading: `Top ${CONTEXT_LIMITS.hotspots} hotspots by ${h.metric}`,
    lines: [
      `${h.files.length} ${scope} ranked${h.since !== null ? ` over commits since ${day(h.since)}` : ''}${h.historyAvailable ? '' : '; git history unavailable'}`,
    ],
    rows: h.files.slice(0, CONTEXT_LIMITS.hotspots).map((f) => `- ${f.rank}. ${hotspotRow(f, h.metric)}`),
  });
  return { facts, blocks };
}

function thresholdOptions(options) {
  const t = options.thresholds ?? {};
  return { warn: isNum(t.warn) ? t.warn : undefined, critical: isNum(t.critical) ? t.critical : undefined };
}

const functionRow = (fn, path) =>
  `- ${fn.qualifiedName ?? fn.name} CC ${fn.cyclomatic}, cognitive ${orNa(fn.cognitive)}, ${orNa(fn.lines)} lines, ${fn.severity} — ${path}:${fn.startLine}`;

function complexityBuilder(db, sha, _d, options) {
  const c = getComplexity(db, sha, { ...thresholdOptions(options), limit: CONTEXT_LIMITS.functions, moduleLimit: CONTEXT_LIMITS.modules });
  const { stats, thresholds, longTail } = c;
  const facts = {
    commitSha: sha,
    functions: stats.functions,
    files: stats.files,
    medianCc: stats.medianCc,
    p90Cc: stats.p90Cc,
    overWarn: stats.overWarn,
    overCritical: stats.overCritical,
    warn: thresholds.warn,
    critical: thresholds.critical,
  };
  const head = {
    heading: 'Stats',
    lines: [
      `Thresholds: warn above CC ${thresholds.warn}, critical above CC ${thresholds.critical}`,
      `${stats.functions} functions in ${stats.files} files; median CC ${fmt(stats.medianCc)}, P90 CC ${fmt(stats.p90Cc)}; ${stats.overWarn} over warn, ${stats.overCritical} over critical`,
      `Long tail: ${longTail.functionsOver} functions over CC ${longTail.threshold} hold ${longTail.excessTotal} excess CC; the top ${longTail.top.length} hold ${pct(longTail.topShare)} of it`,
    ],
  };
  const worst = { heading: 'Most complex functions', rows: c.topFunctions.map((fn) => functionRow(fn, fn.path)) };
  const modules = {
    heading: 'Modules by average CC',
    rows: c.modules.map((m) => `- ${m.modulePath || '(root)'}: average CC ${fmt(m.avgCc)}, max CC ${m.maxCc}, ${m.functions} functions, ${m.overWarn} over warn`),
  };
  return { facts, blocks: [head, worst, modules] };
}

function fileBuilder(db, sha, d, options) {
  if (!d.selection) return null;
  const m = getFileMetrics(db, sha, d.selection, thresholdOptions(options));
  if (!m) return null;
  const f = m.file;
  const facts = { commitSha: sha, path: m.path, analysed: f !== null };
  const lines = [`File: ${m.path}`];
  if (f) {
    // SCORE-001: metric_file.function_count counts only non-nested functions
    // (the denominator of the file average). "N functions" means every
    // function symbol, as on the File screen's Functions tile, so it comes
    // from the file's metric_function rows.
    const functionCount = m.functions.length;
    Object.assign(facts, {
      language: f.language,
      lines: f.lines,
      loc: f.loc,
      functionCount,
      complexitySum: f.complexitySum,
      complexityMax: f.complexityMax,
    });
    lines.push(
      `Language ${orNa(f.language)}, module ${f.modulePath || '(root)'}${f.isTest ? ', test file' : ''}`,
      `${f.lines} lines, ${f.loc} lines of code, ${functionCount} functions, complexity total ${f.complexitySum}, max ${f.complexityMax}, average per top-level function ${fmt(f.complexityAvg)}`,
    );
  } else {
    lines.push('Not analysed (binary, or the Transform stage has not run).');
  }
  const blocks = [{ heading: 'Metrics', lines }];
  const hist = getFileHistory(db, sha, m.path);
  if (hist.historyAvailable) {
    facts.churnCommits = hist.commits.length;
    blocks.push({
      heading: 'History',
      lines: [`Changes: churn ${hist.commits.length} commits${hist.commits.length ? `, last changed ${day(hist.commits[0].committedAt)}` : ''}`],
      rows: hist.commits
        .slice(0, CONTEXT_LIMITS.fileCommits)
        .map((c) => `- ${c.sha.slice(0, 7)} ${day(c.committedAt)} ${c.authorName}: ${oneLine(c.subject, 100)}${c.isFix ? ' (fix)' : ''}`),
    });
  }
  const fns = [...m.functions].sort((a, b) => b.cyclomatic - a.cyclomatic || a.startLine - b.startLine);
  blocks.push({ heading: 'Functions, most complex first', rows: fns.slice(0, CONTEXT_LIMITS.fileFunctions).map((fn) => functionRow(fn, m.path)) });
  return { facts, blocks };
}

function inventoryBuilder(db, sha) {
  const inv = getInventory(db, sha, { largestLimit: CONTEXT_LIMITS.largestFiles, folderLimit: CONTEXT_LIMITS.folders });
  const t = inv.totals;
  const s = inv.sizeDistribution;
  const facts = { commitSha: sha, files: t.files, sourceFiles: t.sourceFiles, lines: t.lines, sourceLines: t.sourceLines, bytes: t.bytes };
  return {
    facts,
    blocks: [
      {
        heading: 'Totals',
        lines: [
          `${t.files} files (${t.sourceFiles} source, ${t.binaryFiles} binary, ${t.generatedFiles} generated), ${t.lines} lines (${t.sourceLines} in source files), ${t.bytes} bytes`,
          `Source file size in lines: median ${fmt(s.median)}, P90 ${fmt(s.p90)}, max ${s.max}, mean ${fmt(s.mean)}; the largest 10% hold ${pct(s.concentration?.topShare)} of lines`,
        ],
      },
      {
        heading: 'Languages',
        rows: inv.languages.slice(0, CONTEXT_LIMITS.languages).map((l) => `- ${l.language ?? 'Other'}: ${l.files} files, ${l.lines} lines (${pct(l.share)})`),
      },
      { heading: 'Largest files', rows: inv.largestFiles.map((f) => `- ${f.path}: ${f.lines} lines, ${orNa(f.language)}`) },
      { heading: 'Folders', rows: inv.folders.map((f) => `- ${f.folder}: ${f.files} files, ${f.lines} lines`) },
    ],
  };
}

function architectureBuilder(db, sha, d) {
  // Production edges drive cycles, fan-in and fan-out (epic 48 FR-235); the
  // test-only edges are listed apart so Ask can explain a dashed edge.
  const all = getModuleGraph(db, sha, { includeTestOnly: true });
  const testOnly = all.edges.filter((e) => e.testOnly);
  const g = { ...all, edges: all.edges.filter((e) => !e.testOnly) };
  const facts = { commitSha: sha, modules: g.modules.length, edges: g.edges.length, testOnlyEdges: testOnly.length, cycles: g.cycles.length };
  const moduleRow = (m) =>
    `- ${m.path || '(root)'}: ${m.fileCount} files, ${m.loc} loc, fan-in ${m.fanIn}, fan-out ${m.fanOut}, instability ${fmt(m.instability, 2)}, bus factor ${m.busFactor}${m.cycleId !== null ? `, in cycle ${m.cycleId}` : ''}`;
  const blocks = [];
  const selected = d.selection ? g.modules.find((m) => m.path === d.selection) : null;
  if (selected) {
    facts.selection = selected.path;
    const out = g.edges.filter((e) => e.from === selected.path).map((e) => `${e.to} (${e.importCount})`);
    const inc = g.edges.filter((e) => e.to === selected.path).map((e) => `${e.from} (${e.importCount})`);
    blocks.push({
      heading: 'Selected module',
      lines: [moduleRow(selected).slice(2), `Imports: ${out.slice(0, 10).join(', ') || 'none'}`, `Imported by: ${inc.slice(0, 10).join(', ') || 'none'}`],
    });
  }
  const u = g.unresolvedImports;
  blocks.push({
    heading: 'Graph',
    lines: [
      `${g.modules.length} modules, ${g.edges.length} module edges, ${g.cycles.length} import cycles${u ? `; ${pct(u.share)} of imports unresolved` : ''}`,
    ],
  });
  if (g.cycles.length) {
    blocks.push({ heading: 'Cycles', rows: g.cycles.map((c) => `- cycle ${c.cycleId}: ${c.moduleCount} modules, ${c.edgeCount} edges`) });
  }
  if (testOnly.length) {
    blocks.push({
      heading: `${testOnly.length} test-only module edges (only test files import across them; not in cycles, fan-in or fan-out)`,
      rows: testOnly.slice(0, 15).map((e) => `- ${e.from} -> ${e.to} (${e.importCount})`),
    });
  }
  blocks.push({
    heading: 'Modules, largest first',
    rows: [...g.modules].sort((a, b) => b.loc - a.loc || (a.path < b.path ? -1 : 1)).slice(0, 25).map(moduleRow),
  });
  return { facts, blocks };
}

const QUALITY_TABS = Object.freeze(['dup', 'dead', 'types', 'docs', 'tests']);

function qualityTab(db, sha, tab) {
  const limit = CONTEXT_LIMITS.qualityRows;
  switch (tab) {
    case 'dead': {
      const r = getDeadCode(db, sha, { limit });
      // DEADC-013: confident findings first, then possible dynamic use; the
      // "Used only by tests" group (test_only_use) is listed apart, as on screen.
      const rank = (f) => (f.reason === 'test_only_use' ? 2 : f.possibleDynamicUse ? 1 : 0);
      const findings = [...r.findings].sort((a, b) => rank(a) - rank(b));
      return {
        heading: 'Dead Code tab',
        lines: [
          `${r.total} likely dead-code findings listed (confident first, then possible dynamic use, then the "Used only by tests" group); a reason filter narrows the list`,
          'Reasons: unreferenced_export (no import names the export), unimported_file (nothing imports the file), unused_private (a private function nothing references), test_only_use (only test files use it)',
          'Only confident findings (not possible dynamic use, not test_only_use) are counted and scored',
          'Not analysed: tests, fixtures, generated files, .d.ts files and package entries are not analysed',
        ],
        rows: findings.map((f) => `- ${f.path}:${f.startLine} ${f.reason}${f.symbolName ? ` ${f.symbolName}` : ''}${f.possibleDynamicUse ? ' (possible dynamic use)' : ''}`),
      };
    }
    case 'types': {
      const r = getSmells(db, sha, { limit });
      // TSAFE-006: the same note the tab shows (test code not checked, per-file-rule scoring).
      return {
        heading: 'Type Safety tab',
        lines: [`${r.total} smells`, SMELL_SECTION_NOTE],
        rows: r.findings.map((f) => `- ${f.path}:${f.line} [${f.severity}] ${f.ruleId}: ${oneLine(f.message, 100)}`),
      };
    }
    case 'docs': {
      const r = getDocsTodos(db, sha, { limit });
      return {
        heading: 'TODOs tab',
        lines: [`Tags: ${r.tags.map((t) => `${t.tag} ${t.count}`).join(', ') || 'none'}`],
        rows: r.todos.map((t) => `- ${t.path}:${t.line} ${t.tag}: ${oneLine(t.text, 100)}${isNum(t.ageDays) ? ` (${t.ageDays} days old)` : ''}`),
      };
    }
    case 'tests': {
      const r = getUntestedFiles(db, sha, { limit });
      return {
        heading: 'Tests tab',
        lines: [
          `Source files without a mapped test: ${r.untestedFiles} of ${r.sourceFiles}; ${r.testFiles} test files; ${r.inlineTestedFiles} source files tested by ${INLINE_TESTS_TAG}`,
          `Tests map to source files by naming or import convention, not line coverage. ${INLINE_TESTS_RULE}`,
        ],
        rows: [
          ...r.files.map((f) => `- ${f.path}: ${orNa(f.loc)} loc, churn ${orNa(f.churnCommits)} commits`),
          ...r.inlineTested.map((f) => `- ${f.path}: tested by ${INLINE_TESTS_TAG} (line ${f.startLine})`),
        ],
      };
    }
    default: {
      // DUPACC-007: the same definitions the tab and its comparison show.
      const r = getDuplication(db, sha, { limit });
      const d = r.definitions;
      return {
        heading: 'Duplication tab',
        lines: [
          r.available
            ? `${r.total} verified duplicate groups (${r.returned} listed${r.capped ? `, capped at ${r.limit}` : ''}); analysis ${r.status}; ${r.candidates} candidates, ${r.verified} verified, ${r.skipped} skipped`
            : 'Duplication results need a reanalysis with the current detector',
          // DUPHL-004: the report's plain-language wording, never the raw reason code.
          ...(isDuplicationLowerBound(r) ? [`The figures are a lower bound. ${duplicationIncompleteText(r)}`] : []),
          `Minimum ${d.minMatchedTokens} shared tokens. Comments and insignificant whitespace are ignored; tokens are compared in source order; tests included.`,
          `Match kinds: ${['exact', 'structural', 'changed_literal', 'unavailable'].map((k) => `${k} = ${d.matchKinds[k]}`).join(' ')}`,
          `Size: ${d.size}`,
          `Duplicated lines % = ${d.percentage.numerator} ÷ ${d.percentage.denominator}`,
          d.similarity,
          'Compare shows one stored pair side by side from the analysed revision (not the working tree), with renamed identifiers and changed literals highlighted.',
        ],
        rows: r.clusters.map(
          (c) => `- ${c.sharedTokens} shared tokens × ${c.instanceCount} (${c.kind}): ${c.instances.map((i) => `${i.path}:${i.startLine}-${i.endLine}`).join(', ')}`,
        ),
      };
    }
  }
}

/**
 * XLAP-027: the quality score's parts as the Overview breakdown shows them
 * (Anti-patterns in place of smells), scored parts only (HELP-014); [] when
 * the quality sub-score was not scored.
 */
function qualityScoreLine(db, sha) {
  const q = getReportOverview(db, sha).subscores.find((x) => x.key === 'quality' && x.status === 'analysed');
  const text = partRowsText(qualityPartRows(q?.detail), { analysedOnly: true });
  return text ? [`Quality score parts (out of 100): ${text}`] : [];
}

/**
 * XLAP-030 (FR-214): the Anti-patterns panel's count, from the same query the
 * panel reads: warning and default maturity only (never audit), not
 * suppressed, not dismissed (the shared dismissal helper). Null when the
 * database has no anti-pattern tables.
 */
function antipatternStats(db, sha) {
  try {
    return getAntipatternStats(db, sha);
  } catch {
    return null;
  }
}

function antipatternLine(ap) {
  if (!ap) return [];
  if (ap.total === 0) {
    return [`Anti-patterns: 0 shown. ${antipatternCheckedText({ functions: ap.checked?.functions, rules: ap.checked?.rules, findings: 0 })}`];
  }
  return [
    `Anti-patterns: ${ap.total} shown (${ap.byMaturity.default} default, scored; ${ap.byMaturity.warning} warning, not scored; ` +
      `${ap.reached} reached from production; ${ap.noiseBudgetRules} rules over the noise budget, one row each; ${ap.dismissed} dismissed, not shown)`,
  ];
}

function qualityBuilder(db, sha, d) {
  const s = getQualityStats(db, sha);
  const tab = QUALITY_TABS.includes(d.tab) ? d.tab : 'dup';
  const ap = antipatternStats(db, sha);
  const facts = {
    commitSha: sha,
    available: s.available,
    tab,
    ...Object.fromEntries(Object.entries(s.counts).map(([k, v]) => [`${k}Count`, v])),
    ...(ap ? { antipatternCount: ap.total } : {}),
  };
  const strip = {
    heading: 'Stat strip',
    lines: [
      `Duplication: ${s.duplication.clusters} clusters, ${s.duplication.instances} instances, ${s.duplication.duplicatedLines} of ${s.duplication.totalLines} lines (${duplicationShareText(s.duplication, pct(s.duplication.share))})` +
        (isDuplicationLowerBound(s.duplication) ? `. ${duplicationIncompleteText(s.duplication)}` : ''),
      `Dead code: ${s.deadCode.count} confident findings (${s.deadCode.unreferencedExports} unreferenced exports, ${s.deadCode.unimportedFiles} unimported files, ${s.deadCode.unusedPrivates} unused privates); not counted: ${s.deadCode.possibleDynamicUse} possible dynamic use, ${s.deadCode.testOnlyUse} used only by tests`,
      ...antipatternLine(ap),
      `Smells (Type Safety, not scored): ${s.smells.count} (${s.smells.bySeverity.error} error, ${s.smells.bySeverity.warning} warning, ${s.smells.bySeverity.info} info)`,
      ...qualityScoreLine(db, sha),
      `TODOs: ${s.docsTodos.todos} TODO-style comments`,
      `Tests: ${s.tests.untestedFiles} of ${s.tests.sourceFiles} source files without a mapped test, ${s.tests.testFiles} test files, ${s.tests.inlineTestedFiles} source files with ${INLINE_TESTS_TAG}`,
    ],
  };
  return { facts, blocks: [strip, qualityTab(db, sha, tab)] };
}

function depsBuilder(db, sha, d) {
  if (d.tab === 'secrets') {
    // Counts and locations only: never a secret value or its masked preview.
    // Dismissed findings (QFP-007, epic 51 FR-255) are counted apart and
    // marked: they are not scored or raised as risks (QFP-010).
    const r = getSecretFindings(db, sha, { limit: CONTEXT_LIMITS.secrets });
    const reasonLabel = { not_a_problem: 'Not a problem', intended: 'Intended' };
    return {
      facts: {
        commitSha: sha,
        tab: 'secrets',
        total: r.total,
        active: r.active,
        dismissed: r.dismissed,
        critical: r.counts.critical,
        warning: r.counts.warning,
      },
      blocks: [
        {
          heading: 'Secrets tab',
          lines: [
            `${r.active} active possible secrets (${r.counts.critical} critical, ${r.counts.warning} warning); ${r.dismissed} dismissed (not scored, not raised as risks)`,
          ],
          rows: r.findings.map(
            (f) => `- ${f.path}:${f.line} ${f.ruleLabel} (${f.tone})${f.dismissed ? `, dismissed: ${reasonLabel[f.reason] ?? f.reason}` : ''}`,
          ),
        },
      ],
    };
  }
  const { counts } = getDependencySummary(db, sha);
  const list = getDependencies(db, sha, {
    filter: d.filters.filter ?? undefined,
    search: typeof d.filters.search === 'string' ? d.filters.search : undefined,
    limit: CONTEXT_LIMITS.dependencies,
  });
  const facts = { commitSha: sha, tab: 'packages', filter: list.filter, ...counts };
  return {
    facts,
    blocks: [
      {
        heading: 'Header',
        lines: [
          `${counts.total} package versions (${counts.direct} direct, ${counts.dev} dev); ${counts.vulnerable} vulnerable (${counts.critical} critical, ${counts.high} high, ${counts.moderate} moderate, ${counts.low} low), ${counts.outdated} outdated, ${counts.majorBehind} a major version behind, ${counts.deprecated} deprecated, ${counts.licenseIssues} licence issues; ${counts.notChecked} not checked for advisories, ${counts.registryNotChecked} not checked against the registry (${counts.registryNotCheckedDirect} direct)`,
          // DEPCK-006 (epic 47 closeout): what the two checks are, so the answer can explain the counts.
          'Two checks: advisories (OSV.dev) and the package registry (latest version, licence, deprecation). For a package not checked against the registry the latest version, licence and deprecation are unknown, not healthy. Registry lookups take direct dependencies first, within a time budget per registry; the next analysis continues with the rest.',
          // DEPFX-001 (epic 52 FR-257): lockfiles in test code are test data, left out and counted.
          `${counts.testLockfilesSkipped} lockfiles under test folders not counted. Lockfiles in test code (a test folder, or a fixtures / __fixtures__ / __mocks__ / testdata folder anywhere in the path) are test data: not read, not looked up online, not scored. Lockfiles in vendored folders (node_modules, vendor) are ignored and not counted.`,
        ],
      },
      {
        heading: `Packages (filter ${list.filter}${list.search ? `, search "${list.search}"` : ''}: ${list.shown} shown)`,
        // DEPCK-004: a registry-unchecked package says so in place of its latest version.
        rows: list.rows.map(
          (r) =>
            `- ${r.package} ${r.version} (${r.ecosystem}${r.isDirect ? ', direct' : ''}${r.isDev ? ', dev' : ''}): latest ${r.registryStatus === 'checked' ? orNa(r.latestVersion) : 'registry not checked'}, ${r.advisoryCount} advisories${r.maxSeverity ? ` (max ${r.maxSeverity})` : ''}, licence ${orNa(r.license)}${r.flags.length ? `, flags ${r.flags.join(' ')}` : ''}`,
        ),
      },
    ],
  };
}

function historyBuilder(db, sha, d) {
  const stats = getCommitStats(db, sha);
  const facts = { commitSha: sha, historyAvailable: stats.historyAvailable };
  if (!stats.historyAvailable) return { facts, blocks: [{ lines: ['Git history is not available for this repository.'] }] };
  Object.assign(facts, { commits: stats.commits, activeAuthors: stats.activeAuthors, totalAuthors: stats.totalAuthors, windowDays: stats.windowDays });
  const ins = getCommitInsights(db, sha);
  const since = isNum(d.filters.since) ? d.filters.since : undefined;
  const list = getCommitList(db, sha, { limit: CONTEXT_LIMITS.commits, since, firstParent: d.filters.firstParent === true });
  const lines = [
    `Last ${stats.windowDays} days: ${stats.commits} commits (${stats.commitsPrior} the ${stats.windowDays} days before), ${stats.activeAuthors} active of ${stats.totalAuthors} authors, ${stats.mergedPrs.count} merged PRs (estimate), ${stats.reverts} reverts, ${fmt(stats.avgSize.lines, 0)} lines per commit on average, ${pct(stats.offHours.share)} off-hours`,
  ];
  const rc = ins.reviewConcentration;
  if (rc && rc.merges > 0) lines.push(`Merges: ${rc.top.map((e) => e.name).join(', ')} merged ${pct(rc.topShare)} of ${rc.merges}`);
  if (ins.reverts?.topFile) lines.push(`Most reverted file: ${ins.reverts.topFile.path} (${ins.reverts.topFile.reverts})`);
  return {
    facts,
    blocks: [
      { heading: 'Stats', lines },
      {
        heading: `Commits, newest first (${list.total} in range)`,
        rows: list.commits.map((c) => `- ${c.sha.slice(0, 7)} ${day(c.committedAt)} ${c.authorName}: ${oneLine(c.subject, 100)} (+${orNa(c.linesAdded)} -${orNa(c.linesDeleted)})`),
      },
    ],
  };
}

function indexingBuilder(db, sha) {
  const run = getRunStatus(db);
  if (!run) return null;
  // Epic 53 D2 (CCPP-010): the screen's partial-parse note for the open
  // commit, from the same query (pipeline:parse-summary), with its wording.
  const partial = getPartialParseCount(db, sha || run.commitSha);
  const blocks = [
    {
      heading: 'Latest run',
      lines: [`Run ${run.runId} for ${run.commitSha.slice(0, 7)}: ${run.status}${run.error ? ` (${oneLine(run.error)})` : ''}`],
      rows: run.stages.map((s) => `- ${s.stage}: ${s.status}${isNum(s.rowsWritten) ? `, ${s.rowsWritten} rows` : ''}${s.error ? ` (${oneLine(s.error, 100)})` : ''}`),
    },
  ];
  if (partial > 0) {
    blocks.push({
      heading: 'C/C++ partial parses',
      lines: [
        `${partial} C/C++ ${partial === 1 ? 'file' : 'files'} parsed partially (macros). The preprocessor is not run, so a macro that changes the syntax leaves parts of a file unparsed; the definitions that parsed cleanly are kept.`,
      ],
    });
  }
  return {
    facts: { commitSha: run.commitSha, runId: run.runId, status: run.status, partialCFamilyFiles: partial },
    blocks,
  };
}

/**
 * Epic 43 §2 (LOCLLM-003): what "Local LLM only" turns off, what stays local,
 * and the network uses it does not cover. The same rule as describe().remote.
 */
export const LOCAL_LLM_ONLY_LINES = Object.freeze([
  'Local LLM only: a switch at the top of the LLM Provider card, off by default. While it is on, no request is sent to an external LLM service.',
  'External (turned off while it is on): OpenRouter; the Direct API (Anthropic, OpenAI); the Local CLI providers (Claude Code, Codex, Gemini CLI), which send the prompt to their own provider; Ollama with an endpoint that is not on this machine.',
  'Local (still allowed): Local · Embedded, and Ollama on localhost, 127.0.0.1 or ::1.',
  'Turning it on while a remote provider is active moves to Local · Embedded. The OpenRouter, Direct API and Local CLI tabs are then disabled, and the title-bar badge says Local only. Every AI feature (Ask, Explain, summaries, diagrams, help, report narrative, Investigate, code map) follows it; a refused request is not sent and not logged in What was sent.',
  'Turning it off changes nothing else: pick a provider again, for example OpenRouter, and click Use This Provider.',
  'Out of scope (not LLM requests): online dependency lookups (they have their own switch), embedding or LLM model downloads, and the MCP server (external agents calling in).',
]);

/** Settings needs no repo data; `db` and `sha` are unused. */
function settingsBuilder(_db, _sha, _d, options) {
  const state = typeof options.localLlmOnly === 'boolean' ? options.localLlmOnly : null;
  const facts = state === null ? {} : { localLlmOnly: state };
  const lines = [...(state === null ? [] : [`Local LLM only: ${state ? 'on' : 'off'}`]), ...LOCAL_LLM_ONLY_LINES];
  return { facts, blocks: [{ heading: 'Local LLM only', lines }] };
}

/** Screens whose context needs no repository database or snapshot. */
const NO_REPO_SCREENS = Object.freeze(['settings']);

const BUILDERS = Object.freeze({
  overview: reportBuilder,
  report: reportBuilder,
  indexing: indexingBuilder,
  inventory: inventoryBuilder,
  architecture: architectureBuilder,
  complexity: complexityBuilder,
  quality: qualityBuilder,
  deps: depsBuilder,
  hotspots: hotspotsBuilder,
  history: historyBuilder,
  file: fileBuilder,
  settings: settingsBuilder,
});

/** Screens that have a context builder; every other screen answers an empty context. */
export const CONTEXT_SCREENS = Object.freeze(Object.keys(BUILDERS));

/** The most recently analysed snapshot, when the caller gives no commit. */
function latestCommit(db) {
  return db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, rowid DESC LIMIT 1').get()?.commit_sha ?? null;
}

/**
 * The bounded summary of what a screen shows for the open repo's snapshot.
 *
 * @param {import('better-sqlite3').Database|null} db  the per-repo insight.db (readonly is fine)
 * @param {{screen: string, selection?: string, tab?: string, filters?: object}} descriptor
 * @param {{commitSha?: string, thresholds?: {warn?: number, critical?: number}, maxTokens?: number}} [options]
 *        commitSha: the analysed commit (default: the latest snapshot); thresholds: the
 *        Complexity setting; maxTokens: the budget (default and ceiling SCREEN_CONTEXT_MAX_TOKENS)
 * @returns {{screen: string|null, text: string, facts: object, truncated: boolean}}
 */
export function buildScreenContext(db, descriptor, options = {}) {
  const d = normaliseDescriptor(descriptor);
  if (!d) return emptyScreenContext(descriptor?.screen);
  const builder = BUILDERS[d.screen];
  const noRepo = NO_REPO_SCREENS.includes(d.screen);
  if (!builder || (!db && !noRepo)) return emptyScreenContext(d.screen);
  const commitSha = noRepo ? null : typeof options.commitSha === 'string' && options.commitSha ? options.commitSha : latestCommit(db);
  if (!commitSha && d.screen !== 'indexing' && !noRepo) return emptyScreenContext(d.screen);
  const built = builder(db, commitSha, d, options);
  if (!built) return emptyScreenContext(d.screen);
  const maxTokens = isNum(options.maxTokens) && options.maxTokens > 0 ? Math.min(options.maxTokens, SCREEN_CONTEXT_MAX_TOKENS) : SCREEN_CONTEXT_MAX_TOKENS;
  const { text, truncated } = render(TITLES[d.screen] ?? d.screen, built.blocks, maxTokens);
  // render keeps text.length <= 4 * maxTokens, so estimateTokens(text) <= maxTokens.
  if (estimateTokens(text) > maxTokens) return { screen: d.screen, text: '', facts: built.facts, truncated: true };
  return { screen: d.screen, text, facts: built.facts, truncated };
}
