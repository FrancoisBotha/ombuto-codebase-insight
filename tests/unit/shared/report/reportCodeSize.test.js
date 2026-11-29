// @vitest-environment happy-dom
// SCORE-005 (epic 50, FR-247): the Markdown and HTML summaries show "Lines of
// code" with the source and test figures: "N (source S, tests T)". Without
// the split (an older model) only the total is shown.
import { describe, it, expect } from 'vitest';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { fullModel, RENDER_OPTIONS } from './reportMarkdownFixtures.js';

function modelWith(summary) {
  const m = fullModel();
  Object.assign(m.sections.summary, summary);
  return m;
}

const mdLocRow = (md) => md.split('\n').find((l) => l.startsWith('| Lines of code |'));

function htmlLocCell(m) {
  const doc = new DOMParser().parseFromString(renderReportHtml(m, { appVersion: '0.1.0', generatedAt: new Date(0) }), 'text/html');
  const cell = [...doc.querySelectorAll('.cell')].find((c) => c.querySelector('.cell-label')?.textContent === 'Lines of code');
  expect(cell, 'no Lines of code cell').toBeDefined();
  return cell.textContent;
}

describe('report summary: lines of code with source and test figures (SCORE-005)', () => {
  const split = { loc: 56789, sourceLoc: 50000, testLoc: 6789 };

  it('the Markdown summary reads "Lines of code: N (source S, tests T)"', () => {
    expect(mdLocRow(renderReportMarkdown(modelWith(split), RENDER_OPTIONS))).toBe('| Lines of code | 56,789 (source 50,000, tests 6,789) |');
  });

  it('the HTML summary reads "Lines of code: N (source S, tests T)"', () => {
    const text = htmlLocCell(modelWith(split));
    expect(text).toContain('56,789 (source 50,000, tests 6,789)');
  });

  it('without the split only the total is shown', () => {
    const m = modelWith({ loc: 1234, sourceLoc: undefined, testLoc: undefined });
    expect(mdLocRow(renderReportMarkdown(m, RENDER_OPTIONS))).toBe('| Lines of code | 1,234 |');
    expect(htmlLocCell(m)).not.toContain('source');
  });
});
