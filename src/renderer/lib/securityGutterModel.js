// Files security gutter (SECF-012, epic 29 FR-176). Turns the
// security:fileLines answer for the open file into a per-line marker function
// for CodeView, and builds the finding panel from the line's findings and
// their security:finding details (title, severity, confidence, evidence ladder
// spelled out, fix, and a link to the finding on the Security screen). The
// marker sits in its own gutter beside the secret markers, with a shield icon
// so the two never look alike.

/** The Security screen id and the location key holding its selected finding id. */
export const SECURITY_SCREEN = 'security';
export const SECURITY_SEL_KEY = 'secSel';

/** Severity display: badge tone, marker colour token and label (worst first). */
export const SECURITY_SEVERITY = Object.freeze({
  critical: { tone: 'red', fg: 'var(--om-danger)', label: 'CRITICAL' },
  high: { tone: 'orange', fg: 'var(--om-tone-orange-fg)', label: 'HIGH' },
  medium: { tone: 'yellow', fg: 'var(--om-warning)', label: 'MEDIUM' },
  low: { tone: 'blue', fg: 'var(--om-blue)', label: 'LOW' },
});
const SEVERITY_ORDER = Object.keys(SECURITY_SEVERITY);
const CONFIDENCE_ORDER = ['high', 'medium', 'low'];
const CONFIDENCE_LABEL = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };

const sevOf = (s) => (s in SECURITY_SEVERITY ? s : 'low');
const rank = (order, v) => {
  const i = order.indexOf(v);
  return i < 0 ? order.length : i;
};

/** Marker icon: distinct from the secret markers (mdi-alert-octagon / mdi-alert). */
export const SECURITY_MARKER_ICON = 'mdi-shield-alert';

/**
 * @param {{path: string, lines: Array<{id: number, line: number, startLine: number, endLine: number,
 *          ruleId: string, title: string, severity: string, confidence: string}>}|null} answer
 * @param {string} filePath the open file; an answer for another path is ignored
 * @returns {((lineNo: number) => {severity: string, fg: string, tip: string, findings: object[]}|null)|null}
 *   null when the file has no (unsuppressed) findings.
 */
export function securityLineFn(answer, filePath) {
  if (!answer || answer.path !== filePath || !Array.isArray(answer.lines) || answer.lines.length === 0) return null;
  const byLine = new Map();
  for (const f of answer.lines) {
    if (!Number.isFinite(f?.line)) continue;
    if (!byLine.has(f.line)) byLine.set(f.line, []);
    byLine.get(f.line).push(f);
  }
  if (byLine.size === 0) return null;
  const marks = new Map();
  for (const [line, findings] of byLine) {
    const sorted = [...findings].sort(
      (a, b) => rank(SEVERITY_ORDER, sevOf(a.severity)) - rank(SEVERITY_ORDER, sevOf(b.severity))
        || rank(CONFIDENCE_ORDER, a.confidence) - rank(CONFIDENCE_ORDER, b.confidence)
        || (a.id ?? 0) - (b.id ?? 0),
    );
    const severity = sevOf(sorted[0].severity);
    marks.set(line, {
      severity,
      fg: SECURITY_SEVERITY[severity].fg,
      tip: 'Security: ' + sorted.map((f) => f.title || f.ruleId).join(', '),
      findings: sorted,
    });
  }
  return (lineNo) => marks.get(lineNo) ?? null;
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);

/**
 * The evidence ladder in words (epic 29 FR-175), one line per evidence kind.
 * @param {string[]|null} kinds metric_security_finding.evidence
 * @param {number} [entryPoints] entry points reached
 * @param {'call'|'import'|'none'} [reach]
 */
export function evidenceLines(kinds, entryPoints = 0, reach = 'none') {
  if (!Array.isArray(kinds)) return [];
  return kinds.map((k) => {
    switch (k) {
      case 'pattern': return 'Pattern match only';
      case 'literal': return 'Argument is a literal';
      case 'nonliteral': return 'Argument is not a literal';
      case 'interpolated': return 'Argument is built by interpolation';
      case 'source': return 'A request source is in the same function';
      case 'reach': {
        const n = Number(entryPoints) || 0;
        const how = reach === 'call' || reach === 'import' ? ' (by ' + reach + ')' : '';
        return 'Reached by ' + plural(n, 'production entry point', 'production entry points') + how;
      }
      case 'sanitiser': return 'A sanitiser is applied, which lowers the confidence';
      default: return String(k);
    }
  });
}

/**
 * The finding panel for one marked line: each finding's title, severity and
 * confidence, plus its evidence, CWE and fix once its detail has loaded.
 * @param {ReturnType<ReturnType<typeof securityLineFn>>} mark
 * @param {number} line
 * @param {Record<number, object|null>} details security:finding answers by id (missing = still loading)
 */
export function securityPanelView(mark, line, details) {
  if (!mark) return null;
  const D = details || {};
  return {
    line,
    findings: mark.findings.map((f) => {
      const sev = SECURITY_SEVERITY[sevOf(f.severity)];
      const has = Object.prototype.hasOwnProperty.call(D, f.id);
      const d = has ? D[f.id] : null;
      const start = d?.startLine ?? f.startLine ?? line;
      const end = d?.endLine ?? f.endLine ?? start;
      return {
        key: line + ':' + f.id,
        id: f.id,
        title: d?.title || f.title || f.ruleId,
        ruleId: f.ruleId,
        severityLabel: sev.label,
        tone: sev.tone,
        confidenceLabel: CONFIDENCE_LABEL[d?.confidence ?? f.confidence] ?? 'Confidence unknown',
        lines: start === end ? 'line ' + start : 'lines ' + start + '–' + end,
        loading: !has,
        unavailable: has && !d,
        message: d?.message ?? null,
        evidence: d ? evidenceLines(d.evidence, d.entryPointsReached, d.reach) : [],
        cwe: d && Array.isArray(d.cwe) ? d.cwe.join(', ') : '',
        owasp: d?.owasp ? d.owasp + (d.owaspName ? ' ' + d.owaspName : '') : '',
        fix: d?.fix ?? null,
      };
    }),
  };
}
