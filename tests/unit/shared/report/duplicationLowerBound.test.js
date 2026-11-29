// DUPHL-004 (epic 49 FR-242): an incomplete duplication analysis is presented
// as a lower bound with a plain-language reason from one shared table
// (duplicationText.js REASON_TEXT). Reports say "at least N%" and give the
// sentence under the Duplication row; the raw reason codes never reach a
// user-facing string. The quality sub-score detail marks the lower bound
// without changing the score.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  REASON_TEXT,
  duplicationIncompleteText,
  duplicationQualifiers,
} from '../../../../src/shared/report/duplicationText.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { qualityScore, WEIGHTS_VERSION } from '../../../../src/shared/report/healthScore.js';
import { fullModel, RENDER_OPTIONS } from './reportMarkdownFixtures.js';

const CANDIDATE_SENTENCE = 'The repository has more repeated code shapes than one run checks, so the figure is a lower bound.';
const CODES = /candidate_budget|grouping_budget/;

const DUP = {
  available: true,
  incomplete: true,
  status: 'incomplete',
  reason: 'candidate_budget',
  algorithmVersion: 'duplication-v2',
  includesTests: true,
  clusters: 2,
  instances: 5,
  duplicatedLines: 600,
  totalLines: 4000,
  share: 0.15,
  candidates: 37767,
  verified: 24690,
  skipped: 2012967,
};

function withDuplication(duplication) {
  const m = fullModel();
  m.sections.quality = { ...m.sections.quality, duplication };
  return m;
}
const html = (m) => renderReportHtml(m, RENDER_OPTIONS).replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ');
const md = (m) => renderReportMarkdown(m, RENDER_OPTIONS);

describe('duplicationText · incomplete wording (DUPHL-004)', () => {
  it('REASON_TEXT explains both budgets in plain words', () => {
    expect(REASON_TEXT.candidate_budget).toBe(CANDIDATE_SENTENCE);
    expect(typeof REASON_TEXT.grouping_budget).toBe('string');
    expect(REASON_TEXT.grouping_budget).toMatch(/lower bound/);
    expect(REASON_TEXT.grouping_budget).not.toMatch(CODES);
  });

  it('duplicationIncompleteText gives the sentence plus "X of Y candidate matches checked"', () => {
    const t = duplicationIncompleteText({ reason: 'candidate_budget', candidate_count: 37767, skipped_count: 2012967 });
    expect(t).toContain(CANDIDATE_SENTENCE);
    expect(t).toContain('37,767 of 2,050,734 candidate matches checked');
    // The report-model (camelCase) shape gives the same text.
    expect(duplicationIncompleteText(DUP)).toBe(t);
    expect(duplicationIncompleteText({ reason: 'grouping_budget', candidates: 10, skipped: 1 })).toContain(REASON_TEXT.grouping_budget);
  });

  it('an unknown reason gives a generic sentence, never the code', () => {
    const t = duplicationIncompleteText({ reason: 'budget_exhausted', candidates: 4, skipped: 2 });
    expect(t).not.toContain('budget_exhausted');
    expect(t).toMatch(/lower bound/);
    expect(t).toContain('4 of 6 candidate matches checked');
    expect(duplicationIncompleteText({})).toMatch(/lower bound/);
  });

  it('duplicationQualifiers never emits the raw reason code', () => {
    for (const reason of ['candidate_budget', 'grouping_budget', 'budget_exhausted']) {
      const q = duplicationQualifiers({ ...DUP, reason }).join(' ');
      expect(q).not.toContain(reason);
      expect(q).toMatch(/incomplete/i);
    }
  });
});

describe('report renderers · lower bound (DUPHL-004)', () => {
  it.each([['HTML', html], ['Markdown', md]])('%s: an incomplete analysis says "at least N%" and gives the sentence', (_, render) => {
    const out = render(withDuplication(DUP));
    expect(out).toMatch(/at least 15%/);
    expect(out).toContain(CANDIDATE_SENTENCE);
    expect(out).toContain('37,767 of 2,050,734 candidate matches checked');
  });

  it('Markdown puts the sentence under the Duplication row', () => {
    const lines = md(withDuplication(DUP)).split('\n');
    const row = lines.findIndex((l) => l.startsWith('| Duplication |'));
    expect(row).toBeGreaterThanOrEqual(0);
    const after = lines.slice(row + 1).findIndex((l) => l.includes(CANDIDATE_SENTENCE));
    expect(after).toBeGreaterThanOrEqual(0);
  });

  it('HTML puts the sentence in the Duplication row, after the figure', () => {
    const raw = renderReportHtml(withDuplication(DUP), RENDER_OPTIONS);
    const row = raw.split('\n').find((l) => l.includes('>Duplication</th>'));
    expect(row).toBeDefined();
    expect(row.indexOf('at least 15%')).toBeGreaterThanOrEqual(0);
    expect(row.indexOf(CANDIDATE_SENTENCE)).toBeGreaterThan(row.indexOf('at least 15%'));
  });

  it.each([['HTML', html], ['Markdown', md]])('%s: a complete analysis is not a lower bound', (_, render) => {
    const out = render(withDuplication({ ...DUP, incomplete: false, status: 'complete', reason: null, skipped: 0 }));
    expect(out).not.toMatch(/at least 15%/);
    expect(out).not.toMatch(/lower bound/);
  });

  it('no rendered report contains a raw duplication reason code', () => {
    const outputs = [];
    for (const reason of ['candidate_budget', 'grouping_budget']) {
      outputs.push(renderReportHtml(withDuplication({ ...DUP, reason }), RENDER_OPTIONS));
      outputs.push(md(withDuplication({ ...DUP, reason })));
    }
    const here = path.dirname(fileURLToPath(import.meta.url));
    for (const f of [
      path.resolve(here, 'golden/report-full.md'),
      path.resolve(here, 'golden/report-minimal.md'),
      path.resolve(here, '../../../fixtures/report/golden/report-full.html'),
      path.resolve(here, '../../../fixtures/report/golden/report-minimal.html'),
    ]) outputs.push(fs.readFileSync(f, 'utf8'));
    for (const out of outputs) expect(out).not.toMatch(CODES);
  });
});

describe('quality sub-score · lower bound flag (DUPHL-004)', () => {
  const input = (status) => ({
    sourceFiles: 10,
    untestedFiles: 2,
    duplication: { available: true, status, algorithmVersion: 'duplication-v2', reason: status === 'complete' ? null : 'candidate_budget', duplicatedLines: 600, totalLines: 4000, includesTests: true },
  });

  it('marks an incomplete analysis as a lower bound without changing the score', () => {
    const incomplete = qualityScore(input('incomplete'));
    const complete = qualityScore(input('complete'));
    expect(incomplete.detail.duplication.lower_bound).toBe(true);
    expect(complete.detail.duplication.lower_bound).toBeUndefined();
    expect(incomplete.score).toBe(complete.score);
    expect(incomplete.detail.parts).toEqual(complete.detail.parts);
  });

  it('does not bump WEIGHTS_VERSION (provisional-10 is SCORE-002 and provisional-11 SCORE-003, not this change)', () => {
    expect(WEIGHTS_VERSION).toBe('provisional-11');
  });
});
