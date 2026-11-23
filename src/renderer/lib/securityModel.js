// View-model for the Security screen (SECF-011, epic 29 FR-176, §6). Pure
// functions over the SECF-010 security:* payloads
// (src/main/queries/securityQueries.js): confidence and severity badges,
// reach ("4 routes" / "—"), the confidence-then-severity order, the filters
// (severity, confidence, CWE, language, rule, suppressed), the stat strip,
// the evidence ladder spelled out, the code lines around a match and the
// inline suppression comment. No source text is stored by the analysis; the
// code lines come from the file content, as Files shows it.

/** Confidence badges (§6): high red, medium amber, low neutral and labelled a signal. */
export const CONFIDENCE_BADGE = Object.freeze({
  high: Object.freeze({ rank: 0, tone: 'red', label: 'HIGH', tip: 'High confidence: a request source reaches the sink, or production entry points reach it.' }),
  medium: Object.freeze({ rank: 1, tone: 'yellow', label: 'MEDIUM', tip: 'Medium confidence: the argument is not a literal.' }),
  low: Object.freeze({ rank: 2, tone: 'neutral', label: 'LOW', tip: 'Low confidence: a signal, not a verdict. The pattern matched, with no other evidence.' }),
});

/** Severity badges in the existing four tones (as Dependencies advisories). */
export const SEVERITY_BADGE = Object.freeze({
  critical: Object.freeze({ rank: 0, tone: 'red', label: 'CRITICAL' }),
  high: Object.freeze({ rank: 1, tone: 'orange', label: 'HIGH' }),
  medium: Object.freeze({ rank: 2, tone: 'yellow', label: 'MEDIUM' }),
  low: Object.freeze({ rank: 3, tone: 'blue', label: 'LOW' }),
});

const SEVERITIES = Object.keys(SEVERITY_BADGE);
const CONFIDENCES = Object.keys(CONFIDENCE_BADGE);

/** Table columns: key and header label. */
export const SECURITY_COLUMNS = Object.freeze([
  { k: 'conf', l: 'Confidence' },
  { k: 'sev', l: 'Severity' },
  { k: 'title', l: 'Rule' },
  { k: 'loc', l: 'Location' },
  { k: 'cwe', l: 'CWE' },
  { k: 'reach', l: 'Reach' },
]);

/** The filter dropdowns, in order. */
export const SECURITY_FILTERS = Object.freeze([
  { k: 'severity', l: 'Severity', all: 'All severities' },
  { k: 'confidence', l: 'Confidence', all: 'All confidence' },
  { k: 'cwe', l: 'CWE', all: 'All CWEs' },
  { k: 'language', l: 'Language', all: 'All languages' },
  { k: 'rule', l: 'Rule', all: 'All rules' },
]);

/** The empty state (§6): the scan is heuristic, so "nothing found" never means "secure". */
export const SECURITY_EMPTY =
  "No likely security issues found for this commit. This is a heuristic scan — it doesn't prove the code is safe.";

const SUPPRESSION_LABEL = Object.freeze({ inline: 'Suppressed inline', repo: 'Suppressed by a repo rule' });

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "4 routes" for findings reached by production entry points, "—" otherwise. */
export function reachLabel(entryPointsReached) {
  const n = Number(entryPointsReached);
  return Number.isFinite(n) && n > 0 ? plural(n, 'route', 'routes') : '—';
}

const badgeOf = (table, key, fallback) => table[key] ?? table[fallback];

/** One table row for a security:findings finding. */
export function securityRow(f) {
  const cwe = Array.isArray(f.cwe) ? f.cwe : [];
  return {
    key: f.id,
    id: f.id,
    ruleId: f.ruleId,
    title: f.title || f.ruleId,
    language: f.language,
    path: f.path,
    startLine: f.startLine,
    endLine: Number.isFinite(f.endLine) && f.endLine >= f.startLine ? f.endLine : f.startLine,
    loc: `${f.path}:${f.startLine}`,
    cwe,
    cweText: cwe.join(', '),
    severity: f.severity,
    confidence: f.confidence,
    sev: badgeOf(SEVERITY_BADGE, f.severity, 'low'),
    conf: badgeOf(CONFIDENCE_BADGE, f.confidence, 'low'),
    entryPointsReached: f.entryPointsReached ?? 0,
    reachText: reachLabel(f.entryPointsReached),
    suppressed: f.suppressed === true,
    suppression: f.suppression ?? null,
    suppressionText: f.suppressed ? (SUPPRESSION_LABEL[f.suppression] ?? 'Suppressed') : '',
  };
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Sorted copy: confidence (high first), then severity (critical first), then path, line and rule. */
export function sortFindings(rows) {
  return [...rows].sort(
    (a, b) =>
      a.conf.rank - b.conf.rank ||
      a.sev.rank - b.sev.rank ||
      cmp(a.path, b.path) ||
      a.startLine - b.startLine ||
      cmp(a.ruleId, b.ruleId) ||
      a.id - b.id,
  );
}

/**
 * Rows matching every set filter. `suppressed` true shows only suppressed
 * findings; otherwise they are hidden. An empty or missing value is no filter.
 * @param {object[]} rows  securityRow rows
 * @param {{severity?: string, confidence?: string, cwe?: string, language?: string, rule?: string, suppressed?: boolean}} [filters]
 */
export function filterFindings(rows, filters = {}) {
  const F = filters || {};
  const on = (k) => typeof F[k] === 'string' && F[k] !== '';
  return rows.filter(
    (r) =>
      r.suppressed === (F.suppressed === true) &&
      (!on('severity') || r.severity === F.severity) &&
      (!on('confidence') || r.confidence === F.confidence) &&
      (!on('cwe') || r.cwe.includes(F.cwe)) &&
      (!on('language') || r.language === F.language) &&
      (!on('rule') || r.ruleId === F.rule),
  );
}

const ordered = (values, order) => order.filter((v) => values.has(v)).concat([...values].filter((v) => !order.includes(v)).sort());

/** The filter dropdown options: the values present in `rows`, as { value, label }. */
export function filterOptions(rows) {
  const sev = new Set(rows.map((r) => r.severity));
  const conf = new Set(rows.map((r) => r.confidence));
  const cwe = new Set(rows.flatMap((r) => r.cwe));
  const lang = new Set(rows.map((r) => r.language).filter(Boolean));
  const rules = new Map();
  for (const r of rows) if (!rules.has(r.ruleId)) rules.set(r.ruleId, r.title);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return {
    severity: ordered(sev, SEVERITIES).map((v) => ({ value: v, label: cap(v) })),
    confidence: ordered(conf, CONFIDENCES).map((v) => ({ value: v, label: cap(v) })),
    cwe: [...cwe].sort().map((v) => ({ value: v, label: v })),
    language: [...lang].sort().map((v) => ({ value: v, label: v })),
    rule: [...rules.entries()]
      .sort((a, b) => cmp(a[1].toLowerCase(), b[1].toLowerCase()) || cmp(a[0], b[0]))
      .map(([value, label]) => ({ value, label })),
  };
}

/**
 * The stat strip: unsuppressed counts by severity and by confidence, and the
 * suppressed count. `metric` is the glossary id of the cell's tooltip.
 * @param {ReturnType<import('../../main/queries/securityQueries.js').getSecurityStats>|null} stats
 */
export function statStrip(stats) {
  const sev = stats?.bySeverity ?? {};
  const conf = stats?.byConfidence ?? {};
  const n = (v) => (Number.isFinite(v) ? v : 0);
  return [
    ...SEVERITIES.map((s) => ({ k: `sev-${s}`, group: 'severity', l: SEVERITY_BADGE[s].label, tone: SEVERITY_BADGE[s].tone, v: n(sev[s]), metric: 'security_findings' })),
    ...CONFIDENCES.map((c) => ({ k: `conf-${c}`, group: 'confidence', l: CONFIDENCE_BADGE[c].label, tone: CONFIDENCE_BADGE[c].tone, v: n(conf[c]), metric: 'confidence' })),
    { k: 'suppressed', group: 'suppressed', l: 'Suppressed', tone: 'neutral', v: n(stats?.suppressed), metric: 'security_suppressed' },
  ];
}

/**
 * The "Why we think so" lines: one per evidence kind, in the order the
 * ladder recorded them.
 * @param {{evidence?: string[], entryPointsReached?: number, reach?: string}} detail
 */
export function evidenceLines(detail) {
  const n = Number(detail?.entryPointsReached) || 0;
  const via = detail?.reach === 'call' ? ' through calls' : detail?.reach === 'import' ? ' through imports' : '';
  const text = {
    pattern: 'The pattern matched, with no other evidence. Treat it as a signal, not a verdict.',
    literal: 'The argument is a literal. The rule reports it anyway (for example a weak algorithm name).',
    nonliteral: 'The argument is not a literal, so its value is decided at run time.',
    interpolated: 'The argument is built from parts (a template, f-string, concatenation or format call).',
    source: 'The argument comes from a request source in the same function.',
    reach: n > 0 ? `Reached by ${plural(n, 'route', 'routes')} (production entry points)${via}.` : `Reached from a production entry point${via}.`,
    sanitiser: 'A sanitiser is on the path, so the confidence is one step lower.',
  };
  return (detail?.evidence ?? []).map((k) => text[k] ?? k);
}

/**
 * The code lines around a finding: `context` lines either side of
 * startLine..endLine, clamped to the file, the match lines marked `hit`.
 * @returns {Array<{n: number, text: string, hit: boolean}>}  [] without content
 */
export function codeLines(content, startLine, endLine, context = 3) {
  if (typeof content !== 'string') return [];
  const all = content.split(/\r?\n/);
  const a = Math.max(1, startLine);
  const b = Math.max(a, Number.isFinite(endLine) ? endLine : a);
  const from = Math.max(1, a - context);
  const to = Math.min(all.length, b + context);
  const out = [];
  for (let n = from; n <= to; n++) out.push({ n, text: all[n - 1], hit: n >= a && n <= b });
  return out;
}

const HASH_COMMENT = new Set(['python', 'ruby', 'yaml', 'toml', 'shell', 'bash', 'properties', 'dotenv']);

/** The inline suppression comment for a finding's line (or the line above). */
export function suppressComment(ruleId, language) {
  return `${HASH_COMMENT.has(language) ? '#' : '//'} insight-ignore: ${ruleId}`;
}

/** "CWE-89 · OWASP A03:2021 Injection" (OWASP Top 10, 2021). */
export function classificationText(detail) {
  const parts = [];
  const cwe = Array.isArray(detail?.cwe) ? detail.cwe : [];
  if (cwe.length) parts.push(cwe.join(', '));
  if (detail?.owasp) parts.push(`OWASP ${detail.owasp}:2021${detail.owaspName ? ' ' + detail.owaspName : ''}`);
  return parts.join(' · ');
}
