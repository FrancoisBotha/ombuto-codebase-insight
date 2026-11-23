// Metric glossary (epic 21 HELP-001, NFR-041). One entry per metric shown in
// the UI lives in ./metrics.json; tooltips (OmTooltip), the help panel and the
// help chatbot all read it through this module so they never contradict each
// other. Shared by main and the renderer. Pure: no I/O (validateGlossary takes
// its file and schema lookups as arguments; the coverage test supplies them).
//
// Entry fields:
//   id            stable snake_case id (hotspot metric ids match HOTSPOT_METRICS,
//                 sub-scores are `subscore_<report_subscore.score_key>`)
//   name          display name
//   short         the tooltip sentence, at most SHORT_MAX characters
//   long          the help-panel text
//   computedFrom  non-empty list of repo-relative module paths (`src/...`) and
//                 Schema.ddl tables or `table.column`s that compute or hold it
//   formula       optional: how it is computed, in the code's own terms
//   direction     higher_better | higher_worse | neutral
//   thresholds    value bands where the UI colours the value, ascending by
//                 `min` ([] when the UI does not colour it). A band is
//                 { min, label, tone, color?, minExclusive? }: a value is in
//                 the last band whose minimum it reaches (`> min` when
//                 minExclusive, else `>= min`)
//   screens       screen ids (SCREEN_IDS) that show the metric
import metrics from './metrics.json' with { type: 'json' };

/** The screens of epic 21 §3 plus Code Map (epic 26), Repository Settings (epic 33), Security (epic 29) and External Service Calls (epic 35) (insightStore screen ids). */
export const SCREEN_IDS = Object.freeze([
  'welcome',
  'indexing',
  'overview',
  'inventory',
  'architecture',
  'complexity',
  'quality',
  'deps',
  'security',
  'external',
  'hotspots',
  'history',
  'ask',
  'diagrams',
  'codemap',
  'file',
  'report',
  'settings',
  'repo-settings',
]);

export const DIRECTIONS = Object.freeze(['higher_better', 'higher_worse', 'neutral']);

/** Fields every entry must have (`formula` is optional). */
export const REQUIRED_FIELDS = Object.freeze(['id', 'name', 'short', 'long', 'computedFrom', 'direction', 'thresholds', 'screens']);

/** Longest tooltip sentence. */
export const SHORT_MAX = 200;

const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

const BY_ID = new Map(metrics.map((m) => [m.id, m]));

/** The glossary entries, in file order. */
export function allMetrics() {
  return metrics;
}

/**
 * @param {string} id
 * @returns {object|null}  the glossary entry, null when unknown
 */
export function getMetric(id) {
  return BY_ID.get(id) ?? null;
}

/**
 * @param {string} screen  a SCREEN_IDS id
 * @returns {object[]}  the entries shown on that screen, in file order ([] when none / unknown)
 */
export function metricsForScreen(screen) {
  return metrics.filter((m) => Array.isArray(m.screens) && m.screens.includes(screen));
}

const reaches = (value, band) => (band.minExclusive ? value > band.min : value >= band.min);

/**
 * Band of `value` in a band list (see the file header): the last band whose
 * minimum the value reaches.
 * @param {Array<{min: number, minExclusive?: boolean}>} thresholds
 * @param {number} value
 * @returns {object|null}
 */
export function bandIn(thresholds, value) {
  if (!isNum(value) || !Array.isArray(thresholds)) return null;
  let found = null;
  for (const band of thresholds) {
    if (reaches(value, band)) found = band;
    else break;
  }
  return found;
}

/**
 * The colour band the UI puts `value` in for metric `id`.
 * @param {string} id
 * @param {number} value
 * @returns {{min: number, label: string, tone: string, color?: string}|null}  null for unknown ids,
 *   non-numeric values, values below every band and metrics the UI does not colour
 */
export function bandFor(id, value) {
  const m = getMetric(id);
  return m ? bandIn(m.thresholds, value) : null;
}

/**
 * Tables and their columns from Schema.ddl text (plain create-table blocks,
 * one column per line, as the file's conventions require).
 * @param {string} ddl
 * @returns {Map<string, Set<string>>}
 */
export function parseSchemaTables(ddl) {
  const tables = new Map();
  const re = /CREATE TABLE\s+(\w+)\s*\(([\s\S]*?)\n\);/gi;
  for (const m of String(ddl ?? '').matchAll(re)) {
    const cols = new Set();
    for (const line of m[2].split('\n')) {
      const t = line.replace(/--.*$/, '').trim();
      const col = /^(\w+)\s+(INTEGER|TEXT|REAL|BLOB|NUMERIC)\b/i.exec(t);
      if (col) cols.add(col[1]);
    }
    tables.set(m[1], cols);
  }
  return tables;
}

function checkSource(ref, { pathExists, schema }) {
  if (!isText(ref)) return 'computedFrom has an empty item';
  if (ref.includes('/')) return pathExists(ref) ? null : `computedFrom module "${ref}" does not exist`;
  const [table, column, extra] = ref.split('.');
  if (extra !== undefined) return `computedFrom "${ref}" is not a table or table.column`;
  const cols = schema.get(table);
  if (!cols) return `computedFrom table "${table}" is not in Schema.ddl`;
  if (column !== undefined && !cols.has(column)) return `computedFrom column "${ref}" (${column}) is not in Schema.ddl`;
  return null;
}

function checkThresholds(thresholds) {
  if (!Array.isArray(thresholds)) return ['thresholds must be an array'];
  const errors = [];
  thresholds.forEach((b, i) => {
    if (!b || typeof b !== 'object') return errors.push(`thresholds[${i}] is not an object`);
    if (!isNum(b.min)) errors.push(`thresholds[${i}].min must be a number`);
    if (!isText(b.label)) errors.push(`thresholds[${i}] has no label`);
    if (!isText(b.tone)) errors.push(`thresholds[${i}] has no tone`);
    if (b.minExclusive !== undefined && typeof b.minExclusive !== 'boolean') errors.push(`thresholds[${i}].minExclusive must be a boolean`);
    if (i > 0 && isNum(b.min) && isNum(thresholds[i - 1]?.min) && !(b.min > thresholds[i - 1].min)) {
      errors.push(`thresholds out of order: thresholds[${i}].min ${b.min} must be above ${thresholds[i - 1].min}`);
    }
    return undefined;
  });
  return errors;
}

/**
 * Checks glossary entries (NFR-041). Returns one message per problem, [] when valid.
 * @param {object[]} entries
 * @param {{pathExists: (repoRelativePath: string) => boolean, schema: Map<string, Set<string>>}} ctx
 * @returns {string[]}
 */
export function validateGlossary(entries, ctx) {
  if (!Array.isArray(entries)) return ['glossary must be an array'];
  const errors = [];
  const seen = new Set();
  entries.forEach((e, i) => {
    const where = `entry ${isText(e?.id) ? e.id : `#${i}`}`;
    const err = (msg) => errors.push(`${where}: ${msg}`);
    if (!e || typeof e !== 'object') return err('is not an object');
    for (const f of REQUIRED_FIELDS) if (!(f in e) || e[f] === null || e[f] === undefined) err(`missing required field ${f}`);
    if ('id' in e) {
      if (!isText(e.id) || !/^[a-z][a-z0-9_]*$/.test(e.id)) err('id must be snake_case');
      else if (seen.has(e.id)) err('duplicate id');
      else seen.add(e.id);
    }
    if ('name' in e && !isText(e.name)) err('name must be text');
    if ('short' in e) {
      if (!isText(e.short)) err('short must be text');
      else if (e.short.length > SHORT_MAX) err(`short is ${e.short.length} characters, over ${SHORT_MAX}`);
    }
    if ('long' in e && !isText(e.long)) err('long must be text');
    if ('formula' in e && e.formula !== null && !isText(e.formula)) err('formula must be text when present');
    if ('direction' in e && !DIRECTIONS.includes(e.direction)) err(`direction "${e.direction}" is not one of ${DIRECTIONS.join(', ')}`);
    if ('computedFrom' in e) {
      if (!Array.isArray(e.computedFrom) || e.computedFrom.length === 0) err('computedFrom must be a non-empty list');
      else for (const ref of e.computedFrom) {
        const problem = checkSource(ref, ctx);
        if (problem) err(problem);
      }
    }
    if ('thresholds' in e) for (const problem of checkThresholds(e.thresholds)) err(problem);
    if ('screens' in e) {
      if (!Array.isArray(e.screens) || e.screens.length === 0) err('screens must be a non-empty list');
      else for (const s of e.screens) if (!SCREEN_IDS.includes(s)) err(`unknown screen id "${s}"`);
    }
    return undefined;
  });
  return errors;
}
