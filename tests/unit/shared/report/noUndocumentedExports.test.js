// DUPACC-008: the undocumented-exports metric is dropped from shareable
// reports (HTML and Markdown), the report fixture model, the metric glossary
// and the Code Quality help screen. Route documentation status is unrelated
// and stays.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { fullModel as fullHtmlModel } from '../../../fixtures/report/reportModels.js';
import { fullModel as fullMdModel, RENDER_OPTIONS } from './reportMarkdownFixtures.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const UNDOC = /undocumented[ _-]?exports?/i;

/** A model whose quality section still carries the retired count, as an old caller might send. */
function withLegacyCount(model) {
  model.sections.quality.undocumentedExports = 42;
  return model;
}

describe('no undocumented exports in reports, models and help (DUPACC-008)', () => {
  it('the HTML report does not show undocumented exports', () => {
    const html = renderReportHtml(withLegacyCount(fullHtmlModel()), { appVersion: '0.1.0', generatedAt: new Date(Date.UTC(2026, 10, 21)) });
    expect(html).toContain('TODOs');
    expect(html).not.toMatch(UNDOC);
  });

  it('the Markdown report does not show undocumented exports', () => {
    const md = renderReportMarkdown(withLegacyCount(fullMdModel()), RENDER_OPTIONS);
    expect(md).toContain('TODOs');
    expect(md).not.toMatch(UNDOC);
  });

  it('the report fixtures and golden files carry no undocumented-export count', () => {
    for (const rel of [
      'tests/fixtures/report/fullModel.json',
      'tests/fixtures/report/golden/report-full.html',
      'tests/unit/shared/report/golden/report-full.md',
      'tests/unit/shared/report/reportMarkdownFixtures.js',
    ]) {
      expect(read(rel), rel).not.toMatch(UNDOC);
    }
  });

  it('metrics.json has no undocumented_exports entry and the quality sub-score text drops it', () => {
    const metrics = JSON.parse(read('src/shared/help/metrics.json'));
    const list = Array.isArray(metrics) ? metrics : metrics.metrics;
    expect(list.map((m) => m.id)).not.toContain('undocumented_exports');
    const quality = list.find((m) => /quality/.test(m.id) && /sub-score/i.test(m.short ?? ''));
    expect(quality).toBeDefined();
    expect(JSON.stringify(quality)).not.toMatch(/undocumented/i);
    expect(quality.long).toMatch(/TODOs per source file/);
  });

  it('the Code Quality help screen does not mention undocumented exports', () => {
    const md = read('src/shared/help/screens/quality.md');
    expect(md).not.toMatch(/undocumented/i);
    expect(md).toMatch(/TODO \/ FIXME \/ HACK/);
  });

  it('FR-046 no longer lists undocumented_exports', () => {
    const fr = read('docs/Functional Requirements/FunctionalRequirements.md').split('\n').find((l) => l.startsWith('| FR-046 '));
    expect(fr).toBeDefined();
    expect(fr).not.toMatch(/undocumented/i);
    expect(fr).toMatch(/todo_count/);
  });

  it('source modules named by the ticket no longer mention undocumented exports', () => {
    for (const rel of [
      'src/main/report/reportModel.js',
      'src/worker/report/providers.js',
      'src/main/help/screenContext.js',
      'src/shared/ipcChannels.js',
      'src/renderer/data/insightData.js',
      'src/main/queries/qualityQueries.js',
      'src/shared/report/healthScore.js',
      'src/shared/report/reportHtml.js',
      'src/shared/report/reportMarkdown.js',
      'src/renderer/lib/qualityModel.js',
      'src/renderer/views/QualityView.vue',
      'src/worker/stages/loadReporting.js',
    ]) {
      expect(read(rel), rel).not.toMatch(UNDOC);
    }
  });
});
