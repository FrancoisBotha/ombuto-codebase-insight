// Assumptions & scoring help section (XLAP-029, epic 41 §3.7a, FR-219). Shared
// by main (the help chatbot) and the renderer (the help panel). Pure: it reads
// only the generated register (./assumptions.json, scripts/generate-assumptions.mjs)
// and the metric glossary, so what Help says is what the code runs on.
//
// assumptionsHelp() is the help screen: a card per health sub-score and per
// Code Quality part (weight, limit, formula, what counts and what does not,
// input assumptions), the scoring-method history, and the whole register
// grouped by area (including how Key Risks are chosen and ordered).
//
// assumptionsForQuestion() picks the register entries the help chatbot is
// given for a question about why something was or was not flagged or scored,
// so its answer can cite them ([assumption:<id>]).
import register from './assumptions.json' with { type: 'json' };
import { getMetric } from './glossary.js';

/** The help panel topic id (helpStore.topic) and its title. */
export const ASSUMPTIONS_TOPIC = 'assumptions';
export const ASSUMPTIONS_TITLE = 'Assumptions & scoring';

/** Register areas, in register order (assumptionsGenerator.js AREAS). */
export const REGISTER_AREAS = Object.freeze(['anti-patterns', 'quality score', 'health score', 'key risks']);

/** The area of the Key Risks ranking entries (KRISK-004, epic 45). */
export const KEY_RISKS_AREA = 'key risks';

export const AREA_TITLES = Object.freeze({
  'anti-patterns': 'Anti-patterns',
  'quality score': 'Code Quality score',
  'health score': 'Health score',
  'key risks': 'Key Risks',
});

/**
 * Groups inside each area: an entry goes to the first group with a matching
 * prefix (`x.` matches ids under x; `x` matches x itself and ids under it).
 * Anything unmatched lands in "Other", so every entry is shown.
 */
const AREA_GROUPS = Object.freeze({
  'anti-patterns': [
    ['Precision charter', ['antipatterns.charter.', 'antipatterns.noise-budget', 'antipatterns.languages.']],
    ['What counts as non-production code', ['antipatterns.paths.']],
    ['Rules', ['antipatterns.rule.']],
    ['When a rule stays silent', ['antipatterns.excuse.']],
    ['Intent signals and library models', ['antipatterns.models.', 'antipatterns.model.']],
    ['Resolution and reach', ['antipatterns.resolution.', 'antipatterns.reach.', 'antipatterns.overlaps']],
    ['Maturity', ['antipatterns.maturity.']],
    ['Graduation gates', ['antipatterns.gate.']],
    ['Fingerprints, dismissals and suppression', ['antipatterns.fingerprint', 'antipatterns.dismissals', 'antipatterns.suppression.', 'antipatterns.extract.']],
    ['Known limits', ['antipatterns.limits.']],
  ],
  'quality score': [
    ['Weights, limits and formulas', ['quality.weight.', 'quality.limit.', 'quality.formula.', 'quality.points.']],
    ['What each part counts', ['quality.']],
  ],
  'health score': [
    ['Scoring method', ['health.weights_version', 'health.history.']],
    ['Weights and constants', ['health.weight.', 'health.constant.']],
    ['Sub-scores', ['health.']],
  ],
  'key risks': [
    ['In one line', ['risks.rule']],
    ['Which files get an ownership risk', ['risks.ownership.']],
    ['Ranking, category cap and limit', ['risks.ranking.']],
    ['Severity', ['risks.severity.']],
  ],
});

/** Which health sub-score each healthScore.js credit constant belongs to. */
const CONSTANT_SUBSCORE = Object.freeze({
  BAND_CREDIT: 'complexity',
  CHURN_TOP_SHARE: 'churn_concentration',
  BUS_FACTOR_TARGET: 'ownership',
  ADVISORY_CREDIT: 'dependencies',
  LICENSE_CREDIT: 'dependencies',
  DEPRECATED_CREDIT: 'dependencies',
  MAJOR_BEHIND_CREDIT: 'dependencies',
  DEPENDENCY_DIRECT_WEIGHT: 'dependencies',
  SECRET_PROVIDER_CREDIT: 'secrets',
  SECRET_ENTROPY_CREDIT: 'secrets',
});

/** Register assumptions each quality part's inputs rest on, beyond its own entry. */
const PART_INPUTS = Object.freeze({
  duplication: ['quality.not-analysed-parts'],
  dead_code: ['quality.source-files'],
  antipatterns: ['quality.source-files', 'quality.not-analysed-parts', 'quality.smells-not-scored'],
  docs_todo: ['quality.source-files'],
  tests: ['quality.source-files'],
});

const ENTRIES = Object.freeze(register.entries.map((e) => Object.freeze({ ...e })));
const BY_ID = new Map(ENTRIES.map((e) => [e.id, e]));

/** The register entries, in register order. */
export function registerEntries() {
  return ENTRIES;
}

/** The register entry `id`, or null. */
export function getAssumption(id) {
  return BY_ID.get(id) ?? null;
}

/**
 * How Key Risks are chosen and ordered, in one line: the register's
 * `risks.rule` statement (KRISK-004, generated from the ranking constants),
 * for the help chatbot's Overview screen context
 * (src/main/help/screenContext.js). The other key risks entries, the Overview
 * help page and the Key risk severity metric say the same at more length.
 */
export function keyRisksRuleText(entries = ENTRIES) {
  return entries.find((e) => e.id === 'risks.rule')?.statement ?? '';
}

const matches = (id, prefix) => (prefix.endsWith('.') ? id.startsWith(prefix) : id === prefix || id.startsWith(`${prefix}.`));
const under = (entries, prefix) => entries.filter((e) => e.id.startsWith(prefix));
const statementOf = (by, id) => by.get(id)?.statement ?? '';

/** The value a generated entry documents (its effect ends `NAME = <json>`). */
function documentedValue(e) {
  const i = e?.effect?.lastIndexOf(' = ') ?? -1;
  if (i < 0) return null;
  try {
    return JSON.parse(e.effect.slice(i + 3));
  } catch {
    return null;
  }
}

function groupArea(area, entries) {
  const groups = (AREA_GROUPS[area] ?? []).map(([title, prefixes]) => ({ title, prefixes, entries: [] }));
  const other = { title: 'Other', prefixes: [], entries: [] };
  for (const e of entries) {
    const g = groups.find((x) => x.prefixes.some((p) => matches(e.id, p))) ?? other;
    g.entries.push(e);
  }
  return [...groups, other].filter((g) => g.entries.length).map(({ title, entries: list }) => ({ title, entries: list }));
}

/**
 * The Assumptions & scoring help screen.
 *
 * @param {object[]} [entries]  register entries (default: the generated register)
 * @returns {{
 *   title: string, intro: string,
 *   health: {formula: string, statement: string, notAnalysed: string},
 *   subscores: object[], parts: object[],
 *   history: {current: string|null, versions: Array<{version: string, current: boolean, statement: string, why: string, effect: string}>},
 *   areas: Array<{area: string, title: string, groups: Array<{title: string, entries: object[]}>}>,
 * }}
 */
export function assumptionsHelp(entries = ENTRIES) {
  const by = new Map(entries.map((e) => [e.id, e]));

  const constants = under(entries, 'health.constant.');
  const subscores = under(entries, 'health.weight.').map((w) => {
    const key = w.id.slice('health.weight.'.length);
    const own = by.get(`health.${key}`);
    const consts = constants.filter((c) => CONSTANT_SUBSCORE[c.id.slice('health.constant.'.length).split('.')[0]] === key);
    const qualityLimits = key === 'quality' ? under(entries, 'quality.limit.') : [];
    const limits = [...consts, ...qualityLimits];
    return {
      key,
      anchor: `health.${key}`,
      label: getMetric(`subscore_${key}`)?.name ?? key,
      weight: w.statement,
      limit: limits.length ? limits.map((c) => c.statement) : ['No limit or constant: the sub-score is 100 × the share itself.'],
      formula: getMetric(`subscore_${key}`)?.formula ?? '',
      counts: own?.statement ?? '',
      notCounted: statementOf(by, 'health.not-analysed'),
      inputs: [own?.effect ?? ''].filter(Boolean),
      why: own?.why ?? '',
      entryIds: [w.id, ...(own ? [own.id] : []), ...limits.map((c) => c.id)],
    };
  });

  const parts = under(entries, 'quality.weight.').map((w) => {
    const key = w.id.slice('quality.weight.'.length);
    const own = by.get(`quality.${key}`);
    const limit = by.get(`quality.limit.${key}`);
    const formula = by.get(`quality.formula.${key}`);
    const inputs = (PART_INPUTS[key] ?? []).map((id) => by.get(id)).filter(Boolean);
    return {
      key,
      anchor: `quality.${key}`,
      label: key === 'docs_todo' ? 'TODOs' : key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()).replace('Antipatterns', 'Anti-patterns'),
      weight: w.statement,
      limit: limit?.statement ?? 'No limit: the part is 100 × the share itself.',
      formula: formula?.statement ?? '',
      counts: own?.statement ?? '',
      notCounted: own?.effect ?? '',
      inputs: inputs.map((e) => e.statement),
      why: own?.why ?? '',
      points: key === 'antipatterns' ? under(entries, 'quality.points.').map((e) => e.statement) : [],
      entryIds: [w.id, ...[own, limit, formula].filter(Boolean).map((e) => e.id), ...inputs.map((e) => e.id)],
    };
  });

  const current = documentedValue(by.get('health.weights_version'));
  const history = under(entries, 'health.history.')
    .map((e) => ({ id: e.id, version: e.id.slice('health.history.'.length), current: false, statement: e.statement, why: e.why, effect: e.effect }))
    .reverse();
  history.forEach((v) => (v.current = v.version === current));
  history.sort((a, b) => Number(b.current) - Number(a.current));

  const healthMetric = getMetric('health_score');
  const areas = REGISTER_AREAS.filter((a) => entries.some((e) => e.area === a)).map((area) => ({
    area,
    title: AREA_TITLES[area] ?? area,
    groups: groupArea(area, entries.filter((e) => e.area === area)),
  }));

  return {
    title: ASSUMPTIONS_TITLE,
    intro:
      'Everything the analysis assumes, and everything that goes into the scores, generated from the files the code runs on: the rule catalogue, library models, maturity, gates, path rules, the health-score constants and the Key Risks ranking. Ask about this screen can cite these entries.',
    health: {
      formula: healthMetric?.formula ?? '',
      statement: statementOf(by, 'health.weights_version'),
      notAnalysed: statementOf(by, 'health.not-analysed'),
    },
    subscores,
    parts,
    history: { current: typeof current === 'string' ? current : null, versions: history },
    areas,
  };
}

// --- the register for a help question (AC4) -------------------------------------------

/** At most this many register entries go into a help prompt. */
export const ASSUMPTIONS_FOR_QUESTION_MAX = 6;

const ASKS_WHY = /\b(why|how come|reasons?|how\s+(?:is|are|was|were|does|do|did)|what\s+(?:counts|does|do|did))\b/i;
const ABOUT_FINDINGS_OR_SCORES =
  /\b(flag\w*|report\w*|find\w*|warn\w*|scor\w*|count\w*|weigh\w*|limits?|excus\w*|assum\w*|ignor\w*|skip\w*|exclud\w*|includ\w*|penali[sz]\w*|detect\w*|silent|left out|shown?)\b/i;

const STOP = new Set(
  (
    'the this that these those was were why how what which when where who not does did doesn didn wasn isn aren weren ' +
    'are has have had for and but its from with into about there their they them you your our can could would should ' +
    'come reason reasons any all some get got than then also just only very much more most less'
  ).split(' '),
);

/** Whether a question asks why something was or was not flagged, counted or scored. */
export function isAssumptionQuestion(question) {
  const q = typeof question === 'string' ? question : '';
  return ASKS_WHY.test(q) && ABOUT_FINDINGS_OR_SCORES.test(q);
}

const words = (text) => String(text ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3);
const stem = (w) => w.slice(0, Math.max(4, Math.min(w.length, 5)));

/**
 * The register entries most relevant to a help question, best first; [] when
 * the question is not about why something was or was not flagged or scored.
 *
 * @param {string} question
 * @param {{entries?: object[], max?: number}} [opts]
 * @returns {Array<{id: string, area: string, statement: string, why: string, effect: string, source: string}>}
 */
export function assumptionsForQuestion(question, { entries = ENTRIES, max = ASSUMPTIONS_FOR_QUESTION_MAX } = {}) {
  if (!isAssumptionQuestion(question)) return [];
  const terms = [...new Set(words(question).filter((w) => !STOP.has(w)).map(stem))];
  if (!terms.length) return [];
  const scored = [];
  entries.forEach((e, i) => {
    const idStems = new Set(words(e.id).map(stem));
    const textStems = new Set(words(`${e.statement} ${e.effect} ${e.why}`).map(stem));
    let score = 0;
    for (const t of terms) score += (idStems.has(t) ? 3 : 0) + (textStems.has(t) ? 1 : 0);
    if (score > 0) scored.push({ e, score, i });
  });
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return scored.slice(0, max).map(({ e }) => ({ id: e.id, area: e.area, statement: e.statement, why: e.why, effect: e.effect, source: e.source }));
}
