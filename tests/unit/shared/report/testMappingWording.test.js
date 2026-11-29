// QFP-003 (epic 51 FR-251): the test figure is a naming and import
// convention, not coverage. Reports, the badge label, the Code Quality and
// Overview tiles, the help metrics and the AI and help contexts say "Files
// with a mapped test" / "Source files without a mapped test" with the note
// "By naming or import convention, not line coverage". No user-facing string
// says "Tested files".
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MAPPED_TEST_LABEL,
  UNMAPPED_TEST_LABEL,
  MAPPED_TEST_NOTE,
  TEST_RATIO_LABEL,
} from '../../../../src/shared/report/testMappingText.js';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { BADGE_IDS, BADGE_LABELS } from '../../../../src/shared/report/badges.js';
import { qualityStatCells, testTiles } from '../../../../src/renderer/lib/qualityModel.js';
import { summaryCells } from '../../../../src/renderer/lib/overviewModel.js';
import * as mdFixtures from './reportMarkdownFixtures.js';
import * as htmlFixtures from '../../../fixtures/report/reportModels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const metrics = JSON.parse(read('src/shared/help/metrics.json'));
const metric = (id) => metrics.find((m) => m.id === id);

const HTML_OPTS = { appVersion: '0.1.0', generatedAt: new Date(Date.UTC(2026, 10, 21, 9, 30)) };
const rendered = () => [
  renderReportMarkdown(mdFixtures.fullModel(), mdFixtures.RENDER_OPTIONS),
  renderReportMarkdown(mdFixtures.minimalModel(), mdFixtures.RENDER_OPTIONS),
  renderReportHtml(htmlFixtures.fullModel(), HTML_OPTS),
  renderReportHtml(htmlFixtures.minimalModel(), HTML_OPTS),
];

describe('test mapping wording (QFP-003)', () => {
  it('defines the shared terms', () => {
    expect(MAPPED_TEST_LABEL).toBe('Files with a mapped test');
    expect(UNMAPPED_TEST_LABEL).toBe('Source files without a mapped test');
    expect(MAPPED_TEST_NOTE).toBe('By naming or import convention, not line coverage');
    expect(TEST_RATIO_LABEL).toBe('Test to source file ratio');
  });

  it('Markdown report: "Files with a mapped test", "Source files without a mapped test" and the note', () => {
    const md = renderReportMarkdown(mdFixtures.fullModel(), mdFixtures.RENDER_OPTIONS);
    expect(md).toMatch(/\| Files with a mapped test \| 3 of 4 source files \(75%\) \|/);
    expect(md).toMatch(/\| Source files without a mapped test \| 1 of 4 \|/);
    expect(md).toContain(MAPPED_TEST_NOTE);
    expect(md).not.toContain('Untested source files');
  });

  it('HTML report: the summary cell, the quality row and the note', () => {
    const html = renderReportHtml(htmlFixtures.fullModel(), HTML_OPTS);
    expect(html).toContain('<span class="cell-label">Files with a mapped test</span>');
    expect(html).toContain('<th scope="row">Source files without a mapped test</th>');
    expect(html).toContain(MAPPED_TEST_NOTE);
    expect(html).not.toContain('Source files without a test');
  });

  it('no rendered report fixture says "Tested files"', () => {
    for (const out of rendered()) expect(out).not.toMatch(/Tested files/i);
  });

  it('keeps the badge id tested-files and labels it "mapped tests"', () => {
    expect(BADGE_IDS).toContain('tested-files');
    expect(BADGE_LABELS['tested-files']).toBe('mapped tests');
  });

  it('renames the help metric and explains the convention and its blind spot', () => {
    const ratio = metric('test_to_source_ratio');
    expect(ratio.name).toBe('Test to source file ratio');
    const untested = metric('untested_files');
    expect(untested.name).toBe(UNMAPPED_TEST_LABEL);
    for (const m of [ratio, untested]) {
      const text = `${m.short} ${m.long}`;
      expect(text).toMatch(/naming or import convention/i);
      // one example of indirect testing the convention cannot see
      expect(text).toMatch(/parent's test renders|indirect/i);
      expect(text).not.toMatch(/Coverage \(/);
    }
  });

  it('Code Quality tiles use the same terms', () => {
    const stats = { tests: { testFiles: 5, sourceFiles: 10, untestedFiles: 6, testToSourceRatio: 0.5, inlineTestedFiles: 0 } };
    const keys = qualityStatCells(stats).map((c) => c.k);
    expect(keys).toContain(TEST_RATIO_LABEL);
    expect(keys).toContain(UNMAPPED_TEST_LABEL);
    expect(keys).not.toContain('Untested files');
    const tiles = testTiles(stats).map((c) => c.k);
    expect(tiles).toEqual([TEST_RATIO_LABEL, 'Test files', 'Source files', UNMAPPED_TEST_LABEL]);
  });

  it('the Overview tile uses the same terms', () => {
    const cell = summaryCells({ coverage: { testFiles: 4, sourceFiles: 10, untestedFiles: 3, testToSourceRatio: 0.4 } })
      .find((c) => c.metric === 'test_to_source_ratio');
    expect(cell.k).toBe(TEST_RATIO_LABEL);
    expect(cell.sub).toBe('3 without a mapped test');
  });

  it('the help screen context and AI tools use the same terms', () => {
    const ctx = read('src/main/help/screenContext.js');
    expect(ctx).not.toMatch(/Untested source files|untested of|source files, \$\{[^}]+\} untested`/);
    expect(ctx).toMatch(/without a mapped test/);
    const tools = read('src/main/ai/tools/metricsTools.js');
    expect(tools).not.toMatch(/untested source files/);
    expect(tools).toMatch(/source files without a mapped test/);
  });

  it('no user-facing string in src says "Tested files"', () => {
    const hits = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|mjs|vue|json|md)$/.test(e.name) && /Tested files/.test(fs.readFileSync(p, 'utf8'))) hits.push(p);
      }
    };
    walk(path.join(ROOT, 'src'));
    expect(hits).toEqual([]);
  });
});
