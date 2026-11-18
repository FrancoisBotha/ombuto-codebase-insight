// Files secret gutter (SECRT-007, epic 9 FR-059). Turns the secrets:fileLines
// answer for the open file into a per-line marker function for CodeView and
// the finding panel view. Tone follows the severity system (epic 9 §6):
// provider keys are CRITICAL, entropy-only hits WARNING; a line with both is
// CRITICAL. Only the rule and the masked preview are shown (NFR-015). The code
// pane itself is never masked.
import { SEV } from './constants.js';

const TONES = ['critical', 'warning'];
const toneOf = (t) => (t === 'critical' ? 'critical' : 'warning');

/**
 * @param {{path: string, lines: Array<{line: number, ruleId: string, ruleLabel: string, tone: string, maskedPreview: string}>}|null} answer
 * @param {string} filePath the open file; an answer for another path is ignored
 * @returns {((lineNo: number) => {tone: 'critical'|'warning', fg: string, tip: string, findings: object[]}|null)|null}
 *   null when the file has no findings.
 */
export function secretLineFn(answer, filePath) {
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
    const tone = findings.some((f) => toneOf(f.tone) === 'critical') ? 'critical' : 'warning';
    const sorted = [...findings].sort((a, b) => TONES.indexOf(toneOf(a.tone)) - TONES.indexOf(toneOf(b.tone)));
    marks.set(line, {
      tone,
      fg: SEV[tone].fg,
      tip: 'Secret: ' + sorted.map((f) => f.ruleLabel || f.ruleId).join(', '),
      findings: sorted,
    });
  }
  return (lineNo) => marks.get(lineNo) ?? null;
}

/**
 * The finding panel: rule label, severity and masked preview per finding on
 * the line, or null without a mark.
 * @param {ReturnType<ReturnType<typeof secretLineFn>>} mark
 * @param {number} line
 */
export function secretPanelView(mark, line) {
  if (!mark) return null;
  return {
    line,
    findings: mark.findings.map((f) => {
      const sev = SEV[toneOf(f.tone)];
      return { key: line + ':' + f.ruleId, rule: f.ruleLabel || f.ruleId, label: sev.label, tone: sev.tone, preview: f.maskedPreview };
    }),
  };
}
