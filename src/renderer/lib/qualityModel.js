// Pure view-model for the Code Quality screen (epic 7 FR-047, CQUAL-008).
// Turns the quality:* IPC answers (src/main/queries/qualityQueries.js) into
// the rows the view renders. No DOM, no IPC, no Vue
// (tests/unit/renderer/qualityModel.test.js).
//
// Every row that is a finding carries `path`, `startLine` and `endLine` so the
// view can open Files at those lines (insightStore.openFileAt).
import { formatRepoAge } from './overviewModel.js';
import { duplicationRows } from './duplicationReview.js';
import { SMELL_SECTION_NOTE, INLINE_TESTS_TAG } from '../../shared/help/qualityRules.js';
import { duplicationIncompleteText, duplicationShareText, isDuplicationLowerBound } from '../../shared/report/duplicationText.js';
import { TEST_RATIO_LABEL, UNMAPPED_TEST_LABEL } from '../../shared/report/testMappingText.js';

export { SMELL_SECTION_NOTE, INLINE_TESTS_TAG };

const DASH = '—';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (isNum(v) ? v.toLocaleString() : DASH);
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const fileName = (p) => String(p ?? '').split('/').pop();
const ratio = (v) => (isNum(v) ? v.toFixed(2) : DASH);
/** " · 3 with inline tests" when some files are tested by inline tests (TSAFE-006), else ''. */
const inlineNote = (t) => (isNum(t?.inlineTestedFiles) && t.inlineTestedFiles > 0 ? ` · ${num(t.inlineTestedFiles)} with ${INLINE_TESTS_TAG}` : '');

/** TODO rows at least this old (in days) get the amber highlight (epic 7 §6: 2 years). */
export const TODO_AMBER_DAYS = 730;

/**
 * The missing-tests tones (OmBadge / --om-tone-<tone>-bg / -fg) per test
 * status: a source file with a test, one without, one Transform could not
 * judge (generated, vendored), and a module with only some files tested.
 * Reused by the test map diagram (STAPI-005, epic 20 §6).
 */
export const MISSING_TESTS_TONES = Object.freeze({
  tested: 'green',
  untested: 'red',
  not_analysed: 'neutral',
  partial: 'yellow',
});

const AMBER = 'var(--om-warning)';
const VALUE = 'var(--om-text-value)';

/** The tabs in display order: [key, label, stats.counts key]. */
const TABS = [
  ['dup', 'Duplication', 'duplication'],
  ['dead', 'Dead Code', 'deadCode'],
  ['types', 'Type Safety', 'smells'],
  ['docs', 'TODOs', 'docsTodos'],
  ['tests', 'Tests', 'tests'],
];
export const QUALITY_TAB_KEYS = TABS.map(([k]) => k);

/** "4y 1m", "3m" or "11d" for a blame age in days; a dash when unknown. */
export function formatAge(days) {
  return formatRepoAge(days) ?? DASH;
}

/**
 * The Dead code cell's subtitle: the confident findings by reason, then the
 * uncertain ones the count and score leave out (DEADC-012 / DEADC-013).
 */
function deadCodeSub(dc) {
  const parts = [`${plural(dc.unreferencedExports, 'export')} · ${plural(dc.unimportedFiles, 'file')} · ${num(dc.unusedPrivates)} private`];
  const left = [];
  if (isNum(dc.possibleDynamicUse)) left.push(`${num(dc.possibleDynamicUse)} dynamic`);
  if (isNum(dc.testOnlyUse)) left.push(`${num(dc.testOnlyUse)} test-only`);
  if (left.length) parts.push(`not counted: ${left.join(' · ')}`);
  return parts.join(' · ');
}

/** The stat strip: six { k, v, sub } cells; dashes without stats. */
export function qualityStatCells(stats) {
  const s = stats ?? {};
  const d = s.duplication;
  const dc = s.deadCode;
  const sm = s.smells;
  const dt = s.docsTodos;
  const t = s.tests;
  return [
    // DUPACC-007: no percentage before a current analysis. DUPHL-005: an
    // incomplete one reads "at least N%", its tooltip note the shared why.
    d?.available === false
      ? { k: 'Duplicated lines', v: DASH, sub: 'reanalysis required' }
      : {
          k: 'Duplicated lines',
          v: d && isNum(d.share) ? duplicationShareText(d, `${(d.share * 100).toFixed(1)}%`) : DASH,
          sub: d ? `${plural(d.duplicatedLines, 'line')} · ${plural(d.clusters, 'clone group')}` : '',
          ...(isDuplicationLowerBound(d) ? { note: duplicationIncompleteText(d) } : {}),
        },
    {
      k: 'Dead code',
      v: num(dc?.count),
      sub: dc ? deadCodeSub(dc) : '',
    },
    {
      k: 'Type safety',
      v: num(sm?.count),
      // XLAP-027: smells are listed, not scored (the score part is Anti-patterns).
      sub: sm ? `${num(sm.bySeverity?.error ?? 0)} error · ${num(sm.bySeverity?.warning ?? 0)} warning · ${num(sm.bySeverity?.info ?? 0)} info · not scored` : '',
    },
    {
      k: 'TODO / FIXME / HACK',
      v: num(dt?.todos),
      sub: '',
    },
    {
      k: TEST_RATIO_LABEL,
      v: t ? ratio(t.testToSourceRatio) : DASH,
      sub: t ? `${num(t.testFiles)} / ${num(t.sourceFiles)}${inlineNote(t)}` : '',
    },
    {
      k: UNMAPPED_TEST_LABEL,
      v: num(t?.untestedFiles),
      sub: t ? `of ${plural(t.sourceFiles, 'source file')}` : '',
    },
  ];
}

/** The five tabs: { k, l, n (count pill), active }. */
export function qualityTabs(stats, active) {
  return TABS.map(([k, l, c]) => ({ k, l, n: num(stats?.counts?.[c]), active: k === active }));
}

/**
 * Duplication groups → rows with linkable instances (DUPACC-007): the
 * verified match kind (Exact / Structural / Changed literals / Evidence
 * unavailable, no "Near" and no Dice percentage), the shared token size and
 * each instance's own line span, and the group's stored pairs for the
 * comparison. See src/renderer/lib/duplicationReview.js.
 */
export function cloneRows(dup) {
  return duplicationRows(dup);
}

/**
 * The dead-code reason filter (DEADC-013, epic 39 FR 12) in display order:
 * [key, label]. 'all' is no filter; the others are metric_dead_code.reason.
 */
export const DEAD_REASON_FILTERS = Object.freeze([
  ['all', 'All'],
  ['unreferenced_export', 'Unreferenced export'],
  ['unimported_file', 'Unimported file'],
  ['unused_private', 'Unused private'],
  ['test_only_use', 'Used only by tests'],
]);
const DEAD_REASON = Object.fromEntries(DEAD_REASON_FILTERS.slice(1));
const TEST_ONLY = 'test_only_use';

/** What the dead-code analysis never looks at (the Dead Code section note). */
export const DEAD_CODE_EXCLUSIONS = 'tests, fixtures, generated files, .d.ts files and package entries are not analysed';

/**
 * Dead-code findings → rows, each labelled "likely" with the dynamic-use flag.
 * `testOnly` marks test_only_use findings; `confident` is neither test-only
 * nor possible dynamic use (the findings the counts and scores use, DEADC-012).
 */
export function deadCodeRows(dead) {
  return (dead?.findings ?? []).map((f) => {
    const dynamic = f.possibleDynamicUse === true;
    const testOnly = f.reason === TEST_ONLY;
    return {
      key: f.id,
      path: f.path,
      startLine: f.startLine,
      endLine: f.endLine,
      name: f.symbolName ?? fileName(f.path),
      loc: f.symbolName ? `${f.path}:${f.startLine}` : f.path,
      reason: f.reason,
      reasonLabel: DEAD_REASON[f.reason] ?? f.reason,
      likely: 'likely',
      dynamic,
      testOnly,
      confident: !dynamic && !testOnly,
    };
  });
}

/**
 * The Dead Code list for a reason filter: `main` holds the non-test-only rows,
 * confident ones first (otherwise in query order), and `testOnly` the
 * "Used only by tests" group. An unknown filter is 'all'.
 */
export function deadCodeGroups(rows, reason = 'all') {
  const r = DEAD_REASON[reason] ? reason : 'all';
  const list = (rows ?? []).filter((d) => r === 'all' || d.reason === r);
  const main = list.filter((d) => !d.testOnly);
  return {
    main: [...main.filter((d) => d.confident), ...main.filter((d) => !d.confident)],
    testOnly: list.filter((d) => d.testOnly),
  };
}

/**
 * At least this many findings with the same file and reason are listed as one
 * expandable row (QFP-002, epic 51 FR-250). The list only: storage, counts and
 * scores still count findings.
 */
export const DEAD_CODE_FILE_GROUP_MIN = 5;

/** A group row's noun per reason: "31 unreferenced exports in lineBreak.ts". */
const DEAD_GROUP_NOUN = {
  unreferenced_export: 'unreferenced exports',
  unimported_file: 'unimported files',
  unused_private: 'unused privates',
  test_only_use: 'exports used only by tests',
};

/**
 * One dead-code list (`deadCodeGroups().main` or `.testOnly`) → the entries the
 * view draws. Findings sharing a file and reason, DEAD_CODE_FILE_GROUP_MIN or
 * more of them, become one group entry at the place of their first member:
 * { group: true, key, path, reason, count, label, dynamic, rows }. Every other
 * finding is its row, unchanged (no `group`).
 */
export function deadCodeFileGroups(rows, min = DEAD_CODE_FILE_GROUP_MIN) {
  const list = rows ?? [];
  const byFile = new Map();
  for (const d of list) {
    const k = `${d.path}\u0000${d.reason}`;
    if (!byFile.has(k)) byFile.set(k, []);
    byFile.get(k).push(d);
  }
  const out = [];
  const placed = new Set();
  for (const d of list) {
    const k = `${d.path}\u0000${d.reason}`;
    const members = byFile.get(k);
    if (members.length < min) {
      out.push(d);
      continue;
    }
    if (placed.has(k)) continue;
    placed.add(k);
    out.push({
      group: true,
      key: `group:${d.reason}:${d.path}`,
      path: d.path,
      reason: d.reason,
      reasonLabel: d.reasonLabel,
      count: members.length,
      label: `${num(members.length)} ${DEAD_GROUP_NOUN[d.reason] ?? d.reasonLabel ?? d.reason} in ${fileName(d.path)}`,
      dynamic: members.some((m) => m.dynamic),
      rows: members,
    });
  }
  return out;
}

/** The reason filter buttons: { k, l, n (rows of that reason), active }. */
export function deadReasonFilters(rows, active = 'all') {
  const list = rows ?? [];
  const on = DEAD_REASON[active] ? active : 'all';
  return DEAD_REASON_FILTERS.map(([k, l]) => ({
    k,
    l,
    n: num(k === 'all' ? list.length : list.filter((d) => d.reason === k).length),
    active: k === on,
  }));
}

/** Listed rows by confidence: confident, possible dynamic use, test only, all. */
export function deadCodeCounts(rows) {
  const list = rows ?? [];
  return {
    confident: list.filter((d) => d.confident).length,
    dynamic: list.filter((d) => d.dynamic).length,
    testOnly: list.filter((d) => d.testOnly).length,
    total: list.length,
  };
}

const SEVERITY_TONE = { error: 'red', warning: 'yellow', info: 'blue' };

/** Type Safety smells → rows. */
export function smellRows(smells) {
  return (smells?.findings ?? []).map((f) => ({
    key: f.id,
    path: f.path,
    startLine: f.startLine ?? f.line,
    endLine: f.endLine ?? f.line,
    loc: `${f.path}:${f.line}`,
    rule: f.ruleId,
    language: f.language,
    severity: f.severity,
    tone: SEVERITY_TONE[f.severity] ?? 'neutral',
    message: f.message,
  }));
}

const TAG_TONE = { TODO: 'blue', FIXME: 'yellow', HACK: 'red', XXX: 'red' };

/** TODO rows, oldest first (unknown age last); 2 years or older in amber. */
export function todoRows(docs) {
  const rows = (docs?.todos ?? []).map((t, n) => {
    const aged = isNum(t.ageDays) && t.ageDays >= TODO_AMBER_DAYS;
    return {
      key: `${t.path}:${t.line}:${n}`,
      path: t.path,
      startLine: t.startLine ?? t.line,
      endLine: t.endLine ?? t.line,
      loc: `${t.path}:${t.line}`,
      tag: t.tag,
      tone: TAG_TONE[t.tag] ?? 'neutral',
      text: t.text,
      author: t.authorName ?? DASH,
      ageDays: isNum(t.ageDays) ? t.ageDays : null,
      age: formatAge(t.ageDays),
      aged,
      afg: aged ? AMBER : VALUE,
    };
  });
  return rows.sort((a, b) => (b.ageDays ?? -1) - (a.ageDays ?? -1));
}

/** Untested source files by churn: commits, then lines changed, unknown last, then path. */
export function untestedRows(untested) {
  const files = [...(untested?.files ?? [])];
  const churn = (v) => (isNum(v) ? v : -1);
  files.sort(
    (a, b) =>
      churn(b.churnCommits) - churn(a.churnCommits) ||
      churn(b.churnLines) - churn(a.churnLines) ||
      (a.path < b.path ? -1 : a.path > b.path ? 1 : 0),
  );
  return files.map((f) => ({
    key: f.path,
    path: f.path,
    startLine: f.startLine ?? 1,
    endLine: f.endLine ?? 1,
    churn: isNum(f.churnCommits) ? plural(f.churnCommits, 'change') : 'no history',
    lines: isNum(f.lines) ? plural(f.lines, 'line') : '',
  }));
}

/**
 * Source files tested by inline tests (TSAFE-006, epic 40 §4.6) → rows tagged
 * "inline tests", by path. Each opens Files at its first test module.
 */
export function inlineTestedRows(untested) {
  const files = [...(untested?.inlineTested ?? [])].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return files.map((f) => ({
    key: f.path,
    path: f.path,
    startLine: f.startLine ?? 1,
    endLine: f.endLine ?? f.startLine ?? 1,
    tag: INLINE_TESTS_TAG,
    tone: MISSING_TESTS_TONES.tested,
    modules: isNum(f.modules) ? plural(f.modules, 'test module') : '',
  }));
}

// --- row caps (CQPERF-004, epic 24) ---------------------------------------------
// Each list draws at most ROW_CAP rows at first, with "Show 100 more" and
// "Show all N" beneath it. Measured before choosing the cap (happy-dom, three
// locations per cluster): the full 500-cluster duplication list took about
// 340 ms to render (313–401 ms over 5 runs); 100 clusters about 80 ms.

/** Rows a list draws at first, and how many each "Show more" adds. */
export const ROW_CAP = 100;

/** The first `shown` rows (`Infinity` for all). */
export function visibleRows(rows, shown) {
  const list = rows ?? [];
  return Number.isFinite(shown) ? list.slice(0, Math.max(0, shown)) : list;
}

/** Rows not yet drawn, never below zero. */
export function remainingRows(rows, shown) {
  const n = (rows ?? []).length;
  return Number.isFinite(shown) ? Math.max(0, n - Math.max(0, shown)) : 0;
}

/** "Show 100 more", or "Show 37 more" when fewer remain. */
export function showMoreLabel(remaining) {
  return `Show ${num(Math.min(ROW_CAP, remaining))} more`;
}

/** "Show all N": N is the query total when it exceeds the returned rows, else the returned count. */
export function showAllLabel(total, returned) {
  const n = isNum(total) && total > returned ? total : returned;
  return `Show all ${num(n)}`;
}

/** The capped view of one list: { visible, remaining, more, moreLabel, allLabel }. */
export function rowCap(rows, shown, total) {
  const remaining = remainingRows(rows, shown);
  return {
    visible: visibleRows(rows, shown),
    remaining,
    more: remaining > 0,
    moreLabel: showMoreLabel(remaining),
    allLabel: showAllLabel(total, (rows ?? []).length),
  };
}

/** The Tests tab tiles: test:source ratio, test files, source files, untested files. */
export function testTiles(stats) {
  const t = stats?.tests;
  return [
    { k: TEST_RATIO_LABEL, v: t ? ratio(t.testToSourceRatio) : DASH, sub: `file counts, not line coverage${inlineNote(t)}` },
    { k: 'Test files', v: num(t?.testFiles), sub: 'matched by naming or imports' },
    { k: 'Source files', v: num(t?.sourceFiles), sub: 'files that can have a test' },
    { k: UNMAPPED_TEST_LABEL, v: num(t?.untestedFiles), sub: 'by naming or import convention' },
  ];
}
