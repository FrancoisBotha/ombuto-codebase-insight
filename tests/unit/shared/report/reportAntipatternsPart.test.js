// XLAP-027 (epic 41 §3.6, FR-212): the shareable report (HTML and Markdown)
// shows Anti-patterns as the quality score part instead of smells, lists
// smells as not scored, breaks the quality sub-score into its parts, and
// marks a trend across a weights_version change "Scoring method changed".
import { describe, it, expect } from 'vitest';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { fullModel, RENDER_OPTIONS } from './reportMarkdownFixtures.js';

const PARTS = [
  { key: 'duplication', label: 'Duplication', score: 90, weight: 0.25, analysed: true },
  { key: 'dead_code', label: 'Dead code', score: 80, weight: 0.15, analysed: true },
  { key: 'antipatterns', label: 'Anti-patterns', score: 75, weight: 0.15, analysed: true },
  { key: 'docs_todo', label: 'TODOs', score: 100, weight: 0.15, analysed: true },
  { key: 'tests', label: 'Tests', score: 50, weight: 0.3, analysed: true },
];

function model({ scored = true, weights = true } = {}) {
  const m = fullModel();
  m.sections.health.subscores = [
    ...m.sections.health.subscores,
    { key: 'quality', label: 'Quality', status: 'analysed', score: 70, weight: 1, tone: 'yellow', reason: null, parts: PARTS },
  ];
  m.sections.quality.smells = { ...m.sections.quality.smells, scored: false };
  m.sections.quality.antipatterns = scored
    ? { scored: true, scoredPairs: 4, scoredBySeverity: { error: 1, warning: 3 }, findings: 7 }
    : { scored: false, scoredPairs: 0, scoredBySeverity: { error: 0, warning: 0 }, findings: 0 };
  m.sections.trend.comparability = weights
    ? { comparable: false, boundaries: [{ kind: 'weights', previous: 'provisional-7', current: 'provisional-8', reason: 'The health score formula changed.' }] }
    : { comparable: true, boundaries: [] };
  return m;
}

const mdLine = (md, start) => md.split('\n').find((l) => l.startsWith(start));
const htmlRow = (html, text) => html.split('\n').find((l) => l.includes(text));

describe('Markdown report (XLAP-027)', () => {
  it('the quality section has a scored Anti-patterns row and an unscored Smells row', () => {
    const md = renderReportMarkdown(model(), RENDER_OPTIONS);
    const ap = mdLine(md, '| Anti-patterns');
    expect(ap).toContain('4 file-rule pairs');
    expect(ap).toContain('1 error, 3 warning');
    expect(ap).toMatch(/once per file/i);
    const sm = mdLine(md, '| Smells');
    expect(sm).toContain('6 (2 error, 3 warning, 1 info)');
    expect(sm).toMatch(/not scored/i);
    expect(sm).not.toContain('file-rule pair');
  });

  it('an antipatterns part that is left out says so, never a perfect score', () => {
    const ap = mdLine(renderReportMarkdown(model({ scored: false }), RENDER_OPTIONS), '| Anti-patterns');
    expect(ap).toMatch(/not scored/i);
    expect(ap).toMatch(/default/);
  });

  it('the health section breaks Quality into its parts, Anti-patterns instead of smells', () => {
    const row = mdLine(renderReportMarkdown(model(), RENDER_OPTIONS), '| Quality');
    expect(row).toContain('Anti-patterns 75');
    expect(row).not.toMatch(/smell/i);
  });

  it('the trend section marks the scoring method change', () => {
    const md = renderReportMarkdown(model(), RENDER_OPTIONS);
    expect(md).toContain('Scoring method changed');
    expect(md).toContain('provisional-7 → provisional-8');
    expect(renderReportMarkdown(model({ weights: false }), RENDER_OPTIONS)).not.toContain('Scoring method changed');
  });
});

describe('HTML report (XLAP-027)', () => {
  it('the quality section has a scored Anti-patterns row and an unscored Code smells row', () => {
    const html = renderReportHtml(model(), RENDER_OPTIONS);
    const ap = htmlRow(html, '>Anti-patterns<');
    expect(ap).toContain('4 file-rule pairs');
    const sm = htmlRow(html, 'Code smells');
    expect(sm).toMatch(/not scored/i);
    expect(sm).not.toContain('file-rule pair');
  });

  it('the health section breaks Quality into its parts', () => {
    const html = renderReportHtml(model(), RENDER_OPTIONS);
    expect(htmlRow(html, 'data-subscore="quality"')).toContain('Anti-patterns 75');
  });

  it('the trend section marks the scoring method change', () => {
    const html = renderReportHtml(model(), RENDER_OPTIONS);
    expect(htmlRow(html, 'Scoring method changed')).toContain('provisional-7 → provisional-8');
    expect(renderReportHtml(model({ weights: false }), RENDER_OPTIONS)).not.toContain('Scoring method changed');
  });
});
