// SHARE-001 / NFR-044: the report model holds metrics and file paths only.
// A canary string sits in a fixture source file (its text and a TODO) and is
// the whole value of a detected secret; neither may appear anywhere in the
// serialised model, whichever options are chosen. The model also never
// reads raw_blob_content or the FTS tables.
import { describe, it, expect, afterEach } from 'vitest';
import { buildReportModel } from '../../../../src/main/report/reportModel.js';
import { REPORT_SECTION_KEYS } from '../../../../src/shared/report/reportSections.js';
import { buildReportFixture, recordingDb, CURRENT, CANARY_SOURCE, CANARY_SECRET } from './reportFixture.js';

describe('report model no-source canary (NFR-044)', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  it('the fixture really holds both canaries in the database (source text, TODO, detected secret)', async () => {
    fx = await buildReportFixture();
    const content = fx.db.prepare('SELECT content FROM raw_blob_content').pluck().all().join('\n');
    expect(content).toContain(CANARY_SOURCE);
    expect(content).toContain(CANARY_SECRET);
    expect(fx.db.prepare('SELECT text FROM raw_todo').pluck().all().join('\n')).toContain(CANARY_SOURCE);
    const finding = fx.db.prepare('SELECT path, rule_id, masked_preview FROM metric_secret_finding').get();
    expect(finding).toMatchObject({ path: 'config/app.env', rule_id: 'aws-access-key-id' });
  });

  for (const includeNames of [false, true]) {
    it(`neither canary nor the masked preview appears in the serialised model (includeNames ${includeNames})`, async () => {
      fx = await buildReportFixture();
      const masked = fx.db.prepare('SELECT masked_preview FROM metric_secret_finding').pluck().get();
      const model = buildReportModel(fx.db, CURRENT, { sections: [...REPORT_SECTION_KEYS], includeNames });
      const json = JSON.stringify(model);
      expect(json).not.toContain(CANARY_SOURCE);
      expect(json).not.toContain(CANARY_SECRET);
      expect(json).not.toContain(masked);
      // Not even a fragment of the secret's middle.
      expect(json).not.toContain(CANARY_SECRET.slice(4, 14));
      // The sections did have data (the test is not vacuous).
      expect(model.sections.secrets.total).toBe(1);
      expect(model.sections.quality.todos.count).toBe(1);
    });
  }

  it('never reads raw_blob_content or an FTS table', async () => {
    fx = await buildReportFixture();
    const log = [];
    buildReportModel(recordingDb(fx.db, log), CURRENT, { sections: [...REPORT_SECTION_KEYS] });
    expect(log.length).toBeGreaterThan(0);
    for (const sql of log) {
      expect(sql).not.toMatch(/raw_blob_content/i);
      expect(sql).not.toMatch(/_fts\b|fts5/i);
      expect(sql).not.toMatch(/masked_preview/i);
    }
  });
});
