// Flow reach view model (epic 27 FR-170, NFR-055; FLOW-005). Pure helpers for
// the Hotspots Flow reach column (cell, breakdown tooltip, sort and
// "Chokepoints only" filter), the file view's Flows panel and the Repository
// Settings Entry points list. Input shapes are the FLOW-004 IPC answers
// (src/main/queries/flowQueries.js): listFlowReach rows and getFlowReach.
//
// Reach is a lower bound (NFR-055): the headline count uses strong edges only;
// name-only (weak) reach is always reported apart and never added to it.
//
// Totals (epic 51 FR-256, QFP-009): "entry points" are production entry points;
// the repository totals give test entries apart ("38 entry points, 12 test entries").
import { entryPointTotalsText } from '../../shared/report/entryPointTotals.js';

/** Kind → [singular, plural] for the breakdown tooltip. */
const KIND_NOUNS = Object.freeze({
  http_route: ['HTTP route', 'HTTP routes'],
  cli_command: ['CLI command', 'CLI commands'],
  main: ['main', 'mains'],
  job: ['job', 'jobs'],
  message: ['message consumer', 'message consumers'],
  ipc: ['IPC handler', 'IPC handlers'],
  event: ['event handler', 'event handlers'],
  public_api: ['public API function', 'public API functions'],
  user: ['user entry point', 'user entry points'],
  test: ['test', 'tests'],
});

/** Kind order for the breakdown (epic 27 §6). */
const KIND_ORDER = Object.freeze(Object.keys(KIND_NOUNS));

/**
 * The Flows panel's kind groups, in the epic 27 §6 order. Tests come after
 * these, collapsed by default.
 */
export const FLOW_PANEL_GROUPS = Object.freeze([
  { id: 'http', label: 'HTTP routes', kinds: ['http_route'] },
  { id: 'cli', label: 'CLI commands', kinds: ['cli_command'] },
  { id: 'main', label: 'Mains', kinds: ['main'] },
  { id: 'jobs', label: 'Jobs and messages', kinds: ['job', 'message'] },
  { id: 'ipc', label: 'IPC and events', kinds: ['ipc', 'event'] },
  { id: 'public_api', label: 'Public API', kinds: ['public_api'] },
  { id: 'user', label: 'User', kinds: ['user'] },
].map((g) => Object.freeze({ ...g, kinds: Object.freeze(g.kinds) })));

export const TESTS_GROUP_LABEL = 'Tests';

/** The muted note's tooltip (epic 27 §6): what approximate reach means. */
export const APPROXIMATE_TIP =
  'Part of this reach comes from the import graph (the entry file has no call edges, e.g. a language without call ' +
  'extraction) or from name-only calls, so it is less certain than call-graph reach.';

const n = (v) => (Number.isFinite(v) ? v : 0);
const plural = (count, one, many) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
const kindNoun = (kind, count) => {
  const [one, many] = KIND_NOUNS[kind] ?? [kind, kind];
  return plural(count, one, many);
};

/** "Chokepoint for 9 entry points" (epic 27 §6). */
export const chokepointTip = (count) => `Chokepoint for ${plural(n(count), 'entry point', 'entry points')}`;

/** "Reached by 31 of 38 entry points" */
export const reachedBy = (reach, total) => `Reached by ${n(reach).toLocaleString()} of ${n(total).toLocaleString()} entry points`;

/** "In this repository: 38 entry points, 12 test entries" (FR-256). */
export const repoTotalsNote = (totalProd, totalTest) => `In this repository: ${entryPointTotalsText(n(totalProd), n(totalTest))}`;

/** "(29 HTTP routes, 2 mains)" from a by-kind count map, in kind order; '' when empty. */
function breakdown(byKind) {
  if (!byKind || typeof byKind !== 'object') return '';
  const kinds = Object.keys(byKind)
    .filter((k) => k !== 'test' && n(byKind[k]) > 0)
    .sort((a, b) => {
      const ia = KIND_ORDER.indexOf(a);
      const ib = KIND_ORDER.indexOf(b);
      return (ia === -1 ? KIND_ORDER.length : ia) - (ib === -1 ? KIND_ORDER.length : ib) || (a < b ? -1 : a > b ? 1 : 0);
    });
  return kinds.length ? ` (${kinds.map((k) => kindNoun(k, n(byKind[k]))).join(', ')})` : '';
}

/**
 * The Flow reach cell's tooltip note: the total with the breakdown by kind,
 * the count including weak edges, the tests and the chokepoint line.
 * @param {object|null} row  a listFlowReach row, or null for an unreached file
 * @param {number} [totalProd]  the "of M" when `row` is null
 * @param {number} [totalTest]  the repository's test entries (listFlowReach totalTest); left out when not given
 */
export function flowReachTip(row, totalProd = 0, totalTest = undefined) {
  const total = row ? n(row.totalProd) : n(totalProd);
  const reach = n(row?.reachProd);
  const lines = [`${reachedBy(reach, total)}${breakdown(row?.byKind)}.`];
  const weak = n(row?.reachProdWeak);
  if (weak > reach) lines.push(`${weak.toLocaleString()} including name-only (weak) edges.`);
  if (n(row?.reachTest) > 0) lines.push(`Also reached by ${plural(n(row.reachTest), 'test', 'tests')}.`);
  if (n(row?.chokepointCount) > 0) lines.push(`${chokepointTip(row.chokepointCount)}.`);
  if (row?.approximate) lines.push('Approximate: part of it is import-level or name-only reach.');
  if (Number.isFinite(totalTest)) lines.push(`${repoTotalsNote(total, totalTest)}.`);
  return lines.join(' ');
}

/**
 * One Hotspots Flow reach cell: "31 / 38", the bar width, the chokepoint and
 * untested marks (untested only when has_test = 0; null = not analysed).
 * @param {object|null} row  a listFlowReach row, or null when no entry point reaches the file
 * @param {{hasTest?: boolean|null, totalProd?: number, totalTest?: number}} [file]
 */
export function flowReachCell(row, { hasTest = null, totalProd = 0, totalTest = undefined } = {}) {
  const total = row ? n(row.totalProd) : n(totalProd);
  const reach = n(row?.reachProd);
  const share = total > 0 ? Math.min(1, reach / total) : 0;
  const chokepoints = n(row?.chokepointCount);
  return {
    value: reach,
    text: `${reach.toLocaleString()} / ${total.toLocaleString()}`,
    bar: `${(share * 100).toFixed(1)}%`,
    tip: flowReachTip(row, total, totalTest),
    chokepoint: chokepoints > 0,
    chokepointTip: chokepoints > 0 ? chokepointTip(chokepoints) : '',
    approximate: !!row?.approximate,
    untested: hasTest === false,
    untestedTip: 'Untested: no test maps to this file',
  };
}

/**
 * The Top Files rows: the metric ranking (sort 'metric', the default) or by
 * production flow reach, then weak reach, then the metric rank (sort 'flow');
 * with `chokepoints`, only files that are a chokepoint for at least one entry point.
 * @param {Array<{path: string, rank: number}>} files  ranked by the metric
 * @param {Map<string, object>} flowByPath  listFlowReach rows by path
 * @param {{sort?: 'metric'|'flow', chokepoints?: boolean}} [opts]
 */
export function rankHotspotRows(files, flowByPath, { sort = 'metric', chokepoints = false } = {}) {
  const get = (p) => flowByPath?.get(p) ?? null;
  let list = Array.isArray(files) ? files.slice() : [];
  if (chokepoints) list = list.filter((f) => n(get(f.path)?.chokepointCount) > 0);
  if (sort === 'flow') {
    list.sort((a, b) => {
      const fa = get(a.path);
      const fb = get(b.path);
      return n(fb?.reachProd) - n(fa?.reachProd) || n(fb?.reachProdWeak) - n(fa?.reachProdWeak) || n(a.rank) - n(b.rank);
    });
  }
  return list;
}

/**
 * A route's request flow diagram scope ({ kind: 'route', path, method, route })
 * from an http_route entry point labelled `METHOD /path`; null otherwise.
 */
export function routeFlowScope(entry) {
  if (entry?.kind !== 'http_route' || typeof entry.label !== 'string') return null;
  const m = /^\s*([A-Za-z]+)\s+(\S.*?)\s*$/.exec(entry.label);
  if (!m) return null;
  return { kind: 'route', path: entry.path, method: m[1].toUpperCase(), route: m[2] };
}

function entryRow(e) {
  const line = Number.isFinite(e.line) && e.line >= 1 ? e.line : null;
  return {
    key: e.entryId ?? `${e.kind}:${e.path}:${e.line}:${e.label}`,
    kind: e.kind,
    label: e.label || e.path,
    rule: e.rule ?? '',
    path: e.path,
    line,
    loc: line ? `${e.path}:${line}` : e.path,
    chokepoint: !!e.chokepoint,
    chokepointTip: e.chokepoint ? `Chokepoint for this entry point: dominates ${plural(n(e.dominatedFiles), 'file', 'files')} it reaches` : '',
    weak: e.strong === false,
    importLevel: e.level === 'import',
    flowScope: routeFlowScope(e),
  };
}

/**
 * The file view's Flows panel (epic 27 §6): the headline, the kind groups in
 * FLOW_PANEL_GROUPS order (empty groups left out), the tests group (collapsed
 * by default) and the approximate note.
 * @param {object|null} reach  the getFlowReach answer
 */
export function flowPanelView(reach) {
  if (!reach || typeof reach !== 'object') return { has: false };
  const byKind = new Map();
  for (const g of Array.isArray(reach.groups) ? reach.groups : []) {
    for (const e of Array.isArray(g?.entryPoints) ? g.entryPoints : []) {
      const k = e.kind ?? g.kind;
      if (!byKind.has(k)) byKind.set(k, []);
      byKind.get(k).push(e);
    }
  }
  const known = new Set(FLOW_PANEL_GROUPS.flatMap((g) => g.kinds));
  const groups = FLOW_PANEL_GROUPS.map((g) => ({ id: g.id, label: g.label, rows: g.kinds.flatMap((k) => byKind.get(k) ?? []).map(entryRow) }));
  // A kind this screen does not know yet still shows, after the known ones.
  for (const [k, list] of byKind) if (!known.has(k)) groups.push({ id: k, label: k, rows: list.map(entryRow) });
  const shown = groups.filter((g) => g.rows.length > 0).map((g) => ({ ...g, count: g.rows.length }));
  const testRows = (Array.isArray(reach.tests) ? reach.tests : []).map(entryRow);
  const reachProd = n(reach.reachProd);
  const weak = n(reach.reachProdWeak);
  return {
    has: true,
    headline: reachedBy(reachProd, reach.totalProd),
    totalsNote: repoTotalsNote(reach.totalProd, reach.totalTest),
    reachProd,
    weakNote: weak > reachProd ? `${weak.toLocaleString()} including name-only (weak) edges` : '',
    chokepointNote: n(reach.chokepointCount) > 0 ? chokepointTip(reach.chokepointCount) : '',
    groups: shown,
    tests: { id: 'tests', label: TESTS_GROUP_LABEL, count: testRows.length, rows: testRows, collapsed: true },
    approximate: !!reach.approximate,
    approximateTip: APPROXIMATE_TIP,
    empty: shown.length === 0 && testRows.length === 0,
  };
}

/** Status of a user entry point (SETTINGS_ENTRY_POINTS_GET) → its flag in the list. */
const USER_STATUS = Object.freeze({
  resolved: { unresolved: false, label: '', tip: 'Applied by the last analysis' },
  pending: { unresolved: false, label: 'Not applied yet', tip: 'Applies after re-analysis' },
  unknown_path: { unresolved: true, label: 'File not found', tip: 'No analysed file has this path at HEAD' },
  unknown_symbol: { unresolved: true, label: 'Symbol not found', tip: 'The file has no function or declaration with this name' },
  ambiguous_symbol: { unresolved: true, label: 'Ambiguous symbol', tip: 'More than one declaration has this name; use its qualified name, e.g. Class.method' },
  excluded: { unresolved: true, label: 'Excluded', tip: 'The file is excluded from analysis (Ignored Paths) or vendored' },
});

/** @param {string} status */
export function userEntryStatus(status) {
  return USER_STATUS[status] ?? { unresolved: true, label: 'Not resolved', tip: String(status ?? '') };
}
