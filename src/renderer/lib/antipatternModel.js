// Code Quality Anti-patterns panel view model (XLAP-021, epic 41 §3.7 / §6,
// FR-210), over the XLAP-020 antipatterns:* answers
// (src/main/queries/antipatternQueries.js).
//
// - A row reads as a statement: the consequence (the rule's message) first,
//   then the evidence (the matched and enclosing records, kinds and names
//   only), the reach chip, the fix and the code location. Never just a rule id.
// - Order, by consequence: production reach (call, then import, then none;
//   then more entry points first), then severity (error first), then changed
//   since the last snapshot, then path, line and rule. main already answers in
//   this order; the view sorts again so the groups and rows always agree.
// - Groups: theme → rule → file, each level in the order of its most
//   consequential row.
// - A rule over its noise budget arrives as one summary row
//   (kind 'noise_budget'); it is drawn in place with what it stands for.
// - The empty state names what was checked: "Checked N functions against M
//   rules. Nothing worth flagging." (shared/report/antipatternText.js; with no
//   rule for the repository's languages it says nothing was checked).

import { antipatternCheckedText } from '../../shared/report/antipatternText.js';

const REACH_ORDER = ['call', 'import', 'none'];
const SEVERITY_ORDER = ['error', 'warning'];
const rankOf = (order) => (v) => {
  const i = order.indexOf(v);
  return i === -1 ? order.length : i;
};
const reachRank = rankOf(REACH_ORDER);
const severityRank = rankOf(SEVERITY_ORDER);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** Consequence order over findings (see the header). */
export function byConsequence(a, b) {
  return (
    reachRank(a.reach) - reachRank(b.reach) ||
    num(b.entryPointsReached) - num(a.entryPointsReached) ||
    severityRank(a.severity) - severityRank(b.severity) ||
    (!!a.changed === !!b.changed ? 0 : a.changed ? -1 : 1) ||
    cmp(a.path ?? '', b.path ?? '') ||
    num(a.startLine) - num(b.startLine) ||
    cmp(a.ruleId ?? '', b.ruleId ?? '') ||
    num(a.id) - num(b.id)
  );
}

const THEME_LABELS = Object.freeze({
  async: 'Async',
  performance: 'Performance',
  logic: 'Logic',
  collections: 'Collections',
  'error-handling': 'Error handling',
});

/** A theme id for people: 'error-handling' → 'Error handling'. */
export function themeLabel(theme) {
  if (THEME_LABELS[theme]) return THEME_LABELS[theme];
  const s = String(theme ?? '').replace(/[-_]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Other';
}

const LOOP_NAMES = Object.freeze({
  for: 'for', for_of: 'for…of', for_in: 'for…in', while: 'while', do_while: 'do…while', each: 'each', comprehension: 'comprehension',
});
const code = (s) => `\`${s}\``;

/** One evidence record as a phrase; null when it says nothing a reader could use. */
function evidencePhrase(rec, first) {
  if (!rec || typeof rec !== 'object') return null;
  const lead = (s) => (first ? s[0].toUpperCase() + s.slice(1) : s);
  switch (rec.kind) {
    case 'Call': {
      const name = rec.callee ?? rec.calleeName;
      return name ? lead(`call to ${code(name)}`) : lead('a call');
    }
    case 'Loop': {
      const kind = LOOP_NAMES[rec.loopKind] ?? (rec.loopKind ? String(rec.loopKind).replace(/_/g, ' ') : '');
      const over = rec.variable ? ` over ${code(rec.variable)}` : '';
      return first ? `In a ${kind ? kind + ' ' : ''}loop${over}` : `inside a ${kind ? kind + ' ' : ''}loop${over}`;
    }
    case 'Function': {
      const name = rec.qualifiedName ?? rec.name;
      if (!name) return null;
      return `${first ? 'In' : 'in'} ${rec.isAsync ? 'async ' : ''}${code(name)}`;
    }
    case 'Handler':
      return lead(rec.bareCatchAll ? 'a catch-all handler' : 'an exception handler');
    case 'Branch':
      return lead(rec.branchKind ? `${String(rec.branchKind).replace(/_/g, ' ')} branch` : 'a branch');
    case 'Assign':
      return lead(rec.operator ? `assignment with ${code(rec.operator)}` : 'an assignment');
    case 'Compare':
      return lead(rec.operator ? `comparison with ${code(rec.operator)}` : 'a comparison');
    default:
      return null;
  }
}

/**
 * The evidence records (matched record first, then the ones enclosing it) as
 * one line: "Call to `Message.findOne` · inside a for…of loop over `c` · in `getConvos`".
 */
export function evidenceText(evidence) {
  if (!Array.isArray(evidence)) return '';
  const out = [];
  for (const rec of evidence) {
    if (rec?.kind === 'noise_budget') continue;
    const p = evidencePhrase(rec, out.length === 0);
    if (p) out.push(p);
  }
  return out.join(' · ');
}

/** The reach chip: its label, whether it opens the entry points, and the reach level. */
export function reachChip(f) {
  const n = num(f?.entryPointsReached);
  const level = REACH_ORDER.includes(f?.reach) ? f.reach : 'none';
  if (n <= 0 || level === 'none') return { label: 'No production entry point reaches it', opens: false, level: 'none' };
  const eps = plural(n, 'entry point', 'entry points');
  return { label: level === 'import' ? `Reached by import from ${eps}` : `Reached from ${eps}`, opens: true, level };
}

/** "12 findings of this rule, over its noise budget of 5: shown as one row (11 more hidden)". */
export function noiseBudgetText(nb) {
  const findings = num(nb?.findings);
  const hidden = num(nb?.hidden);
  return `${plural(findings, 'finding', 'findings')} of this rule, over its noise budget of ${num(nb?.budget).toLocaleString('en-US')}: shown as one row (${hidden.toLocaleString('en-US')} more hidden)`;
}

/** A rule id as words, for a rule the catalogue no longer has: 'logic/self-assign-or-compare' → 'Self assign or compare'. */
function ruleWords(ruleId) {
  const tail = String(ruleId ?? '').split('/').pop().replace(/[-_]+/g, ' ').trim();
  return tail ? tail[0].toUpperCase() + tail.slice(1) : 'Anti-pattern';
}

function lineSpan(f) {
  const a = num(f.startLine);
  const b = num(f.endLine);
  if (a < 1) return f.path;
  return b > a ? `${f.path}:${a}–${b}` : `${f.path}:${a}`;
}

/** One finding → its row: consequence, evidence, reach, fix and location, in reading order. */
export function antipatternRow(f) {
  const noise = f.kind === 'noise_budget';
  return {
    consequence: f.message || ruleWords(f.ruleId),
    evidence: evidenceText(f.evidence),
    reach: reachChip(f),
    fix: f.fix || '',
    loc: lineSpan(f),
    key: `ap-${f.id}`,
    id: f.id,
    ruleId: f.ruleId,
    theme: f.theme,
    path: f.path,
    startLine: f.startLine,
    endLine: f.endLine,
    severity: f.severity,
    changed: !!f.changed,
    unverified: !!f.unverified,
    noise,
    noiseText: noise ? noiseBudgetText(f.noiseBudget) : '',
    finding: f,
  };
}

/** Groups items by key, keeping first-appearance order. */
function groupBy(items, keyOf) {
  const out = new Map();
  for (const item of items) {
    const k = keyOf(item);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(item);
  }
  return out;
}

/** Every finding of a groups answer (theme → rule → file → findings). */
function flatten(groups) {
  const out = [];
  for (const t of Array.isArray(groups?.themes) ? groups.themes : []) {
    for (const r of Array.isArray(t?.rules) ? t.rules : []) {
      for (const f of Array.isArray(r?.files) ? r.files : []) {
        for (const x of Array.isArray(f?.findings) ? f.findings : []) if (x && typeof x === 'object') out.push(x);
      }
    }
  }
  return out;
}

/**
 * The groups answer → the panel: themes → rules → files → rows, every level
 * in consequence order, plus the rows in drawing order.
 *
 * @returns {{total: number, rows: object[], noiseBudget: object[],
 *   themes: Array<{theme: string, label: string, count: number,
 *     rules: Array<{ruleId: string, label: string, count: number,
 *       files: Array<{path: string, count: number, rows: object[]}>}>}>}}
 */
export function antipatternGroupsView(groups) {
  if (!groups || typeof groups !== 'object') return { total: 0, themes: [], rows: [], noiseBudget: [] };
  // Sorted once, then grouped by first appearance: each level follows its most consequential row.
  const sorted = flatten(groups).sort(byConsequence);
  const themes = [...groupBy(sorted, (f) => f.theme)].map(([theme, inTheme]) => ({
    theme,
    label: themeLabel(theme),
    count: inTheme.length,
    rules: [...groupBy(inTheme, (f) => f.ruleId)].map(([ruleId, inRule]) => ({
      ruleId,
      label: inRule[0].message || ruleWords(ruleId),
      count: inRule.length,
      files: [...groupBy(inRule, (f) => f.path)].map(([p, inFile]) => ({ path: p, count: inFile.length, rows: inFile.map(antipatternRow) })),
    })),
  }));
  const rows = themes.flatMap((t) => t.rules.flatMap((r) => r.files.flatMap((f) => f.rows)));
  return {
    total: typeof groups.total === 'number' ? groups.total : rows.length,
    themes,
    rows,
    noiseBudget: rows.filter((r) => r.noise),
  };
}

/**
 * "Checked 4,212 functions against 6 rules. Nothing worth flagging.", or, with
 * no rule for the repository's languages, that nothing was checked (QFP-004).
 */
export function antipatternEmptyText(stats) {
  return antipatternCheckedText({ functions: num(stats?.checked?.functions), rules: num(stats?.checked?.rules), findings: 0 });
}
