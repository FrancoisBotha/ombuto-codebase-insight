// Pure view-model for the Code Quality screen (epic 7 FR-047, CQUAL-008).
// Turns the quality:* IPC answers (src/main/queries/qualityQueries.js) into
// the rows the view renders. No DOM, no IPC, no Vue
// (tests/unit/renderer/qualityModel.test.js).
//
// Every row that is a finding carries `path`, `startLine` and `endLine` so the
// view can open Files at those lines (insightStore.openFileAt).
import { formatRepoAge } from './overviewModel.js';

const DASH = '—';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const num = (v) => (isNum(v) ? v.toLocaleString() : DASH);
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;
const fileName = (p) => String(p ?? '').split('/').pop();
const dirName = (p) => String(p ?? '').split('/').slice(0, -1).join('/');
const ratio = (v) => (isNum(v) ? v.toFixed(2) : DASH);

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
  ['docs', 'Docs & TODOs', 'docsTodos'],
  ['tests', 'Tests', 'tests'],
];
export const QUALITY_TAB_KEYS = TABS.map(([k]) => k);

/** "4y 1m", "3m" or "11d" for a blame age in days; a dash when unknown. */
export function formatAge(days) {
  return formatRepoAge(days) ?? DASH;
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
    {
      k: 'Duplicated lines',
      v: d && isNum(d.share) ? `${(d.share * 100).toFixed(1)}%` : DASH,
      sub: d ? `${plural(d.duplicatedLines, 'line')} · ${plural(d.clusters, 'clone group')}` : '',
    },
    {
      k: 'Dead code',
      v: num(dc?.count),
      sub: dc ? `${plural(dc.unreferencedExports, 'export')} · ${plural(dc.unimportedFiles, 'file')} · ${num(dc.unusedPrivates)} private` : '',
    },
    {
      k: 'Type safety',
      v: num(sm?.count),
      sub: sm ? `${num(sm.bySeverity?.error ?? 0)} error · ${num(sm.bySeverity?.warning ?? 0)} warning · ${num(sm.bySeverity?.info ?? 0)} info` : '',
    },
    {
      k: 'TODO / FIXME / HACK',
      v: num(dt?.todos),
      sub: dt ? `${plural(dt.undocumentedExports, 'undocumented export')}` : '',
    },
    {
      k: 'Test : source files',
      v: t ? ratio(t.testToSourceRatio) : DASH,
      sub: t ? `${num(t.testFiles)} / ${num(t.sourceFiles)}` : '',
    },
    {
      k: 'Untested files',
      v: num(t?.untestedFiles),
      sub: t ? `of ${plural(t.sourceFiles, 'source file')}` : '',
    },
  ];
}

/** The five tabs: { k, l, n (count pill), active }. */
export function qualityTabs(stats, active) {
  return TABS.map(([k, l, c]) => ({ k, l, n: num(stats?.counts?.[c]), active: k === active }));
}

/** Duplication clusters → rows with linkable instances. */
export function cloneRows(dup) {
  return (dup?.clusters ?? []).map((c) => ({
    key: c.clusterId,
    kind: c.kind === 'exact' ? 'Exact' : 'Near',
    tone: c.kind === 'exact' ? 'red' : 'yellow',
    lines: num(c.lineCount),
    copies: num(c.instanceCount),
    tokens: num(c.tokenCount),
    sim: isNum(c.similarity) ? `${c.similarity}%` : DASH,
    instances: (c.instances ?? []).map((i, n) => ({
      key: `${i.path}:${i.startLine}:${n}`,
      path: i.path,
      startLine: i.startLine,
      endLine: i.endLine,
      name: `${fileName(i.path)}:${i.startLine}–${i.endLine}`,
      dir: dirName(i.path),
    })),
  }));
}

const DEAD_REASON = {
  unreferenced_export: 'Unreferenced export',
  unimported_file: 'Unimported file',
  unused_private: 'Unused private',
};

/** Dead-code findings → rows, each labelled "likely" with the dynamic-use flag. */
export function deadCodeRows(dead) {
  return (dead?.findings ?? []).map((f) => ({
    key: f.id,
    path: f.path,
    startLine: f.startLine,
    endLine: f.endLine,
    name: f.symbolName ?? fileName(f.path),
    loc: f.symbolName ? `${f.path}:${f.startLine}` : f.path,
    reason: f.reason,
    reasonLabel: DEAD_REASON[f.reason] ?? f.reason,
    likely: 'likely',
    dynamic: f.possibleDynamicUse === true,
  }));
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

/** Files with undocumented exports → rows opening the first undocumented symbol. */
export function undocumentedRows(docs) {
  return (docs?.undocumented ?? []).map((f) => ({
    key: f.path,
    path: f.path,
    startLine: f.startLine,
    endLine: f.endLine,
    n: f.undocumentedExports,
    symbols: (f.symbols ?? []).map((s) => s.name).join(', '),
  }));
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
    { k: 'Test : source files', v: t ? ratio(t.testToSourceRatio) : DASH, sub: 'file counts, not line coverage' },
    { k: 'Test files', v: num(t?.testFiles), sub: 'matched by naming or imports' },
    { k: 'Source files', v: num(t?.sourceFiles), sub: 'files that can have a test' },
    { k: 'Untested files', v: num(t?.untestedFiles), sub: 'no test maps to them' },
  ];
}
