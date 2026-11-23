// SECF-011 (epic 29 FR-176, §6): the Security screen view-model. Pure
// functions over the SECF-010 security:* payloads: badges, reach, sorting,
// filtering, filter options, stat strip, evidence lines, code lines and the
// inline suppression comment.
import { describe, it, expect } from 'vitest';
import {
  CONFIDENCE_BADGE,
  SEVERITY_BADGE,
  SECURITY_EMPTY,
  securityRow,
  reachLabel,
  sortFindings,
  filterFindings,
  filterOptions,
  statStrip,
  evidenceLines,
  codeLines,
  suppressComment,
  classificationText,
} from '../../../src/renderer/lib/securityModel.js';

const f = (over) => ({
  id: 1, ruleId: 'js-sql-string', title: 'SQL built from a string', language: 'javascript',
  path: 'src/db.js', startLine: 10, endLine: 10, cwe: ['CWE-89'], owasp: 'A03',
  severity: 'high', confidence: 'medium', evidence: ['nonliteral'], entryPointsReached: 0, reach: 'none',
  symbolId: null, suppressed: false, suppression: null, ...over,
});

describe('badges', () => {
  it('uses red, amber and neutral for confidence, with "signal" in the low tooltip', () => {
    expect(CONFIDENCE_BADGE.high.tone).toBe('red');
    expect(CONFIDENCE_BADGE.medium.tone).toBe('yellow');
    expect(CONFIDENCE_BADGE.low.tone).toBe('neutral');
    expect(CONFIDENCE_BADGE.low.tip).toMatch(/signal/i);
  });

  it('uses the existing four severity tones', () => {
    expect(Object.fromEntries(Object.entries(SEVERITY_BADGE).map(([k, v]) => [k, v.tone]))).toEqual({
      critical: 'red', high: 'orange', medium: 'yellow', low: 'blue',
    });
  });
});

describe('securityRow and reachLabel', () => {
  it('formats location, CWE and reach', () => {
    const r = securityRow(f({ cwe: ['CWE-78', 'CWE-88'], entryPointsReached: 4, reach: 'call' }));
    expect(r.loc).toBe('src/db.js:10');
    expect(r.cweText).toBe('CWE-78, CWE-88');
    expect(r.reachText).toBe('4 routes');
    expect(r.conf.tone).toBe('yellow');
    expect(r.sev.tone).toBe('orange');
  });

  it('shows a dash without reach, and the singular for one route', () => {
    expect(reachLabel(0)).toBe('—');
    expect(reachLabel(null)).toBe('—');
    expect(reachLabel(1)).toBe('1 route');
    expect(reachLabel(4)).toBe('4 routes');
  });
});

describe('sortFindings', () => {
  it('sorts by confidence, then severity, then path and line', () => {
    const rows = [
      f({ id: 1, confidence: 'low', severity: 'critical' }),
      f({ id: 2, confidence: 'high', severity: 'low' }),
      f({ id: 3, confidence: 'medium', severity: 'critical', path: 'b.js' }),
      f({ id: 4, confidence: 'high', severity: 'critical' }),
      f({ id: 5, confidence: 'medium', severity: 'critical', path: 'a.js', startLine: 9 }),
      f({ id: 6, confidence: 'medium', severity: 'critical', path: 'a.js', startLine: 2 }),
    ].map(securityRow);
    expect(sortFindings(rows).map((r) => r.id)).toEqual([4, 2, 6, 5, 3, 1]);
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4, 5, 6]); // a copy
  });
});

describe('filterFindings and filterOptions', () => {
  const rows = [
    f({ id: 1, severity: 'high', confidence: 'high', cwe: ['CWE-89'], language: 'javascript', ruleId: 'js-sql-string' }),
    f({ id: 2, severity: 'low', confidence: 'low', cwe: ['CWE-327'], language: 'python', ruleId: 'py-weak-hash', title: 'Weak hash' }),
    f({ id: 3, severity: 'high', confidence: 'medium', cwe: ['CWE-78', 'CWE-89'], language: 'python', ruleId: 'py-shell', title: 'Shell' }),
    f({ id: 4, severity: 'high', confidence: 'high', suppressed: true, suppression: 'inline' }),
  ].map(securityRow);
  const ids = (filters) => filterFindings(rows, filters).map((r) => r.id);

  it('hides suppressed findings by default and shows only them behind the suppressed filter', () => {
    expect(ids({})).toEqual([1, 2, 3]);
    expect(ids({ suppressed: true })).toEqual([4]);
  });

  it('filters by severity, confidence, CWE, language and rule, together', () => {
    expect(ids({ severity: 'high' })).toEqual([1, 3]);
    expect(ids({ confidence: 'low' })).toEqual([2]);
    expect(ids({ cwe: 'CWE-89' })).toEqual([1, 3]);
    expect(ids({ language: 'python' })).toEqual([2, 3]);
    expect(ids({ rule: 'py-shell' })).toEqual([3]);
    expect(ids({ language: 'python', severity: 'high' })).toEqual([3]);
    expect(ids({ severity: '' })).toEqual([1, 2, 3]);
  });

  it('lists the values present as options', () => {
    const o = filterOptions(rows);
    expect(o.severity.map((x) => x.value)).toEqual(['high', 'low']);
    expect(o.confidence.map((x) => x.value)).toEqual(['high', 'medium', 'low']);
    expect(o.cwe.map((x) => x.value)).toEqual(['CWE-327', 'CWE-78', 'CWE-89']);
    expect(o.language.map((x) => x.value)).toEqual(['javascript', 'python']);
    expect(o.rule).toContainEqual({ value: 'py-shell', label: 'Shell' });
  });
});

describe('statStrip', () => {
  it('counts by severity and confidence, plus the suppressed count', () => {
    const cells = statStrip({
      total: 5, suppressed: 2,
      bySeverity: { critical: 1, high: 2, medium: 1, low: 1 },
      byConfidence: { high: 2, medium: 2, low: 1 },
    });
    const v = Object.fromEntries(cells.map((c) => [c.k, c.v]));
    expect(v).toMatchObject({
      'sev-critical': 1, 'sev-high': 2, 'sev-medium': 1, 'sev-low': 1,
      'conf-high': 2, 'conf-medium': 2, 'conf-low': 1, suppressed: 2,
    });
  });

  it('shows zeros without stats', () => {
    expect(statStrip(null).every((c) => c.v === 0)).toBe(true);
  });
});

describe('evidenceLines', () => {
  it('spells out the evidence ladder with the route count', () => {
    const lines = evidenceLines({ evidence: ['source', 'reach', 'sanitiser'], entryPointsReached: 4, reach: 'call' });
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/request source/i);
    expect(lines[1]).toMatch(/4 routes/);
    expect(lines[2]).toMatch(/sanitis/i);
  });

  it('labels a pattern-only match as a signal', () => {
    expect(evidenceLines({ evidence: ['pattern'] })[0]).toMatch(/signal/i);
  });
});

describe('codeLines', () => {
  it('returns the match with context and marks the matched lines', () => {
    const content = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const lines = codeLines(content, 10, 11);
    expect(lines[0]).toEqual({ n: 7, text: 'line 7', hit: false });
    expect(lines.at(-1)).toEqual({ n: 14, text: 'line 14', hit: false });
    expect(lines.filter((l) => l.hit).map((l) => l.n)).toEqual([10, 11]);
  });

  it('clamps at the file edges and returns nothing without content', () => {
    expect(codeLines('a\nb', 1, 1).map((l) => l.n)).toEqual([1, 2]);
    expect(codeLines(null, 1, 1)).toEqual([]);
  });
});

describe('suppressComment and classificationText', () => {
  it('uses the language comment marker', () => {
    expect(suppressComment('py-sql-string', 'python')).toBe('# insight-ignore: py-sql-string');
    expect(suppressComment('js-sql-string', 'javascript')).toBe('// insight-ignore: js-sql-string');
  });

  it('names CWE and OWASP as text', () => {
    expect(classificationText({ cwe: ['CWE-89'], owasp: 'A03', owaspName: 'Injection' })).toBe('CWE-89 · OWASP A03:2021 Injection');
  });

  it('has the heuristic empty-state text', () => {
    expect(SECURITY_EMPTY).toBe("No likely security issues found for this commit. This is a heuristic scan — it doesn't prove the code is safe.");
  });
});
