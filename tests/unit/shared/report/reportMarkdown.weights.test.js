// @vitest-environment happy-dom
// SCORE-004 (FR-246): the Markdown health breakdown prints each weight as a
// whole percentage with the pct helper, like the HTML report; a weight-0
// sub-score still reads "Information only" (SCORE-003), never "0%".
import { describe, it, expect } from 'vitest';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { fullModel, RENDER_OPTIONS } from './reportMarkdownFixtures.js';

const sub = (key, label, weight, extra = {}) => ({
  key, label, status: 'analysed', score: 70, weight, tone: 'green', reason: null, ...extra,
});

function modelWith(subscores) {
  const m = fullModel();
  m.sections.health.subscores = subscores;
  return m;
}

/** Weight cell (4th column) of the Markdown health row for `label`. */
function mdWeight(md, label) {
  const row = md.split('\n').find((l) => l.startsWith(`| ${label} |`));
  expect(row, `no Markdown row for ${label}`).toBeDefined();
  return row.split('|').map((c) => c.trim())[3];
}

/** Weight cell (last column) of the HTML health row for `key`. */
function htmlWeight(m, key) {
  const doc = new DOMParser().parseFromString(renderReportHtml(m, { appVersion: '0.1.0', generatedAt: new Date(0) }), 'text/html');
  const row = doc.querySelector(`tr[data-subscore="${key}"]`);
  expect(row, `no HTML row for ${key}`).not.toBeNull();
  return [...row.querySelectorAll('td')].at(-1).textContent.trim();
}

describe('Markdown health breakdown weights (SCORE-004)', () => {
  const m = modelWith([
    sub('complexity', 'Complexity', 1 / 6),
    sub('ownership', 'Ownership', 0.1),
    sub('structure', 'Structure', 0.3),
    sub('quality', 'Quality', 1),
    sub('churn_concentration', 'Churn concentration', 0, { tone: 'neutral', informationOnly: true }),
  ]);
  const md = renderReportMarkdown(m, RENDER_OPTIONS);

  it('prints each weight as a whole percentage', () => {
    expect(mdWeight(md, 'Complexity')).toBe('17%');
    expect(mdWeight(md, 'Ownership')).toBe('10%');
    expect(mdWeight(md, 'Structure')).toBe('30%');
    expect(mdWeight(md, 'Quality')).toBe('100%');
  });

  it('matches the HTML report weight for every scored sub-score', () => {
    for (const [key, label] of [['complexity', 'Complexity'], ['ownership', 'Ownership'], ['structure', 'Structure'], ['quality', 'Quality']]) {
      expect(mdWeight(md, label)).toBe(htmlWeight(m, key));
    }
  });

  it('a weight of 0 prints "Information only", not "0%"', () => {
    expect(mdWeight(md, 'Churn concentration')).toBe('Information only');
    expect(md).not.toMatch(/\|\s*0%\s*\|/);
  });

  it('no decimal weight like "0.1" is left in the health breakdown', () => {
    const rows = md.split('\n').filter((l) => /\/ 100 \|/.test(l));
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.split('|').map((c) => c.trim())[3]).toMatch(/^(\d+%|Information only)$/);
  });
});
