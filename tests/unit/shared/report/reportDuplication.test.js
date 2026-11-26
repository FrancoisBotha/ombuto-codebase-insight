// DUPACC-006: the report renderers (HTML and Markdown) present duplication by
// the verified query contract. Unavailable duplication (a legacy analysis)
// is stated as unavailable, never as "0% of lines"; an incomplete discovery
// is labelled; the scope says that tests are included; and a trend across a
// methodology boundary shows the boundary instead of a delta.
import { describe, it, expect } from 'vitest';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { fullModel, RENDER_OPTIONS } from './reportMarkdownFixtures.js';

const DUP = {
  available: true,
  incomplete: false,
  status: 'complete',
  reason: null,
  algorithmVersion: 'duplication-v1',
  includesTests: true,
  clusters: 2,
  instances: 5,
  duplicatedLines: 120,
  totalLines: 4000,
  share: 0.03,
};

function withDuplication(duplication) {
  const m = fullModel();
  m.sections.quality = { ...m.sections.quality, duplication };
  return m;
}

function withBoundary() {
  const m = fullModel();
  m.sections.trend = {
    ...m.sections.trend,
    health: { current: 72, previous: 60, delta: null, direction: null, comparable: false },
    subscores: [
      { key: 'complexity', label: 'Complexity', current: 68, previous: 70.5, delta: -2.5, direction: 'down', comparable: true },
      { key: 'quality', label: 'Quality', current: 90, previous: 40, delta: null, direction: null, comparable: false },
    ],
    comparability: {
      comparable: false,
      boundaries: [{ kind: 'duplication', previous: 'legacy', current: 'duplication-v1', reason: 'Duplication was measured with a different method (legacy → duplication-v1).' }],
      excludedRisks: { new: 1, resolved: 1 },
    },
  };
  return m;
}

const html = (m) => renderReportHtml(m, RENDER_OPTIONS).replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ');
const md = (m) => renderReportMarkdown(m, RENDER_OPTIONS);

describe('report renderers · verified duplication (DUPACC-006)', () => {
  it.each([['HTML', html], ['Markdown', md]])('%s: shows verified coverage with its test scope', (_, render) => {
    const out = render(withDuplication(DUP));
    expect(out).toMatch(/3(\.0)?%/);
    expect(out).toMatch(/tests included/i);
    expect(out).not.toMatch(/incomplete/i);
  });

  it.each([['HTML', html], ['Markdown', md]])('%s: unavailable duplication is not a zero-percent claim', (_, render) => {
    const out = render(withDuplication({ ...DUP, available: false, status: null, reason: 'reanalysis_required', algorithmVersion: null, clusters: 0, instances: 0, duplicatedLines: 0, share: 0 }));
    const line = out.split('\n').find((l) => /Duplication/.test(l) && /unavailable|not available/i.test(l));
    expect(line, out).toBeDefined();
    expect(line).toMatch(/re-?analy/i);
    expect(line).not.toMatch(/0(\.0)?%/);
  });

  it.each([['HTML', html], ['Markdown', md]])('%s: an incomplete discovery is labelled', (_, render) => {
    expect(render(withDuplication({ ...DUP, incomplete: true, status: 'incomplete', reason: 'budget_exhausted' }))).toMatch(/incomplete/i);
  });

  it.each([['HTML', html], ['Markdown', md]])('%s: a trend across a methodology boundary shows the boundary, not a change', (_, render) => {
    const out = render(withBoundary());
    expect(out).toMatch(/not comparable/i);
    expect(out).toContain('Duplication was measured with a different method');
    expect(out).toMatch(/Quality/);
    expect(out).not.toMatch(/\+50/);
    expect(out).toMatch(/duplication risks? (are|is) not compared|left out/i);
  });
});
