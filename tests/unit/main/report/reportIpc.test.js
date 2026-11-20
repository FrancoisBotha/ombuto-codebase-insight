// SHARE-001: the per-repo report settings (section choice and includeNames,
// electron-store keyed by repoId) and the report:model / settings handlers
// main registers. Electron-free: the store is an in-memory get/set object and
// main's query() / currentRepo() are injected.
import { describe, it, expect, afterEach, vi } from 'vitest';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createReportSettingsStore, openReportSettingsStore } from '../../../../src/main/report/reportSettingsStore.js';
import { createReportHandlers } from '../../../../src/main/report/reportIpc.js';
import {
  REPORT_SECTION_KEYS,
  DEFAULT_REPORT_SETTINGS,
  normaliseReportSettings,
  contributorAlias,
} from '../../../../src/shared/report/reportSections.js';
import { buildReportFixture, CURRENT, ALICE } from './reportFixture.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v) };
}

describe('report sections (shared)', () => {
  it('defaults to every section except the AI narrative, names hidden', () => {
    expect(DEFAULT_REPORT_SETTINGS).toEqual({ sections: REPORT_SECTION_KEYS.filter((k) => k !== 'narrative'), includeNames: false });
  });

  it('normalises: known keys only, report order, no duplicates; includeNames only when true', () => {
    expect(normaliseReportSettings({ sections: ['deps', 'summary', 'deps', 'bogus'], includeNames: 'yes' })).toEqual({
      sections: ['summary', 'deps'],
      includeNames: false,
    });
    expect(normaliseReportSettings(null)).toEqual(DEFAULT_REPORT_SETTINGS);
    expect(normaliseReportSettings({ includeNames: true })).toEqual({ ...DEFAULT_REPORT_SETTINGS, includeNames: true });
  });

  it('aliases contributors A..Z, then AA, AB, ...', () => {
    expect(contributorAlias(0)).toBe('Contributor A');
    expect(contributorAlias(1)).toBe('Contributor B');
    expect(contributorAlias(25)).toBe('Contributor Z');
    expect(contributorAlias(26)).toBe('Contributor AA');
    expect(contributorAlias(27)).toBe('Contributor AB');
  });
});

describe('report settings store (per repo)', () => {
  it('returns the defaults for a repo with nothing stored', () => {
    const s = createReportSettingsStore({ store: memoryStore() });
    expect(s.get('repo-1')).toEqual(DEFAULT_REPORT_SETTINGS);
  });

  it('stores the section choice and includeNames keyed by repoId, merging a partial patch', () => {
    const mem = memoryStore();
    const s = createReportSettingsStore({ store: mem });
    expect(s.set('repo-1', { sections: ['risks', 'summary'] })).toEqual({ sections: ['summary', 'risks'], includeNames: false });
    expect(s.set('repo-1', { includeNames: true })).toEqual({ sections: ['summary', 'risks'], includeNames: true });
    expect(s.get('repo-1')).toEqual({ sections: ['summary', 'risks'], includeNames: true });
    expect(s.get('repo-2')).toEqual(DEFAULT_REPORT_SETTINGS);
    expect(mem.data.reportSettings['repo-1']).toEqual({ sections: ['summary', 'risks'], includeNames: true });
  });

  it('rejects bad values and stores nothing', () => {
    const mem = memoryStore();
    const s = createReportSettingsStore({ store: mem });
    expect(() => s.set('', { includeNames: true })).toThrow(TypeError);
    expect(() => s.set('r', { sections: 'summary' })).toThrow(TypeError);
    expect(() => s.set('r', { sections: ['summary', 'bogus'] })).toThrow(TypeError);
    expect(() => s.set('r', { includeNames: 'yes' })).toThrow(TypeError);
    expect(() => s.set('r', null)).toThrow(TypeError);
    expect(mem.data.reportSettings).toBeUndefined();
  });

  it('reads a corrupt stored entry as normalised settings', () => {
    const s = createReportSettingsStore({ store: memoryStore({ reportSettings: { r: { sections: ['bogus', 'deps'], includeNames: 1 } } }) });
    expect(s.get('r')).toEqual({ sections: ['deps'], includeNames: false });
  });

  it('persists through electron-store', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'report-settings-'));
    try {
      const a = await openReportSettingsStore({ cwd });
      a.set('repo-x', { sections: ['health'], includeNames: true });
      const b = await openReportSettingsStore({ cwd });
      expect(b.get('repo-x')).toEqual({ sections: ['health'], includeNames: true });
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('report handlers (report:model, settings get / set)', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  const REPO = { repoId: 'repo-1', headSha: CURRENT, name: 'fixture-repo' };

  async function handlers({ repo = REPO, withDb = true, settings } = {}) {
    if (withDb) fx = await buildReportFixture();
    const reportSettings = createReportSettingsStore({ store: memoryStore() });
    if (settings) reportSettings.set(repo.repoId, settings);
    const query = vi.fn((fn) => (repo && withDb ? fn(fx.db, repo) : null));
    return {
      reportSettings,
      query,
      h: createReportHandlers({
        query,
        currentRepo: () => repo,
        reportSettings,
        ownershipRisksSetting: () => 'auto',
        secretScan: () => true,
      }),
    };
  }

  it('model() uses the repo\'s stored sections and includeNames by default', async () => {
    const { h } = await handlers({ settings: { sections: ['summary', 'hotspots'], includeNames: false } });
    const m = h.model();
    expect(Object.keys(m.sections)).toEqual(['summary', 'hotspots']);
    expect(m.sections.summary.repoName).toBe('fixture-repo');
    expect(JSON.stringify(m)).not.toContain(ALICE);
  });

  it('model(options) overrides the stored choice for that call only', async () => {
    const { h, reportSettings } = await handlers();
    const m = h.model({ sections: ['hotspots'], includeNames: true });
    expect(Object.keys(m.sections)).toEqual(['hotspots']);
    expect(JSON.stringify(m)).toContain(ALICE);
    expect(reportSettings.get('repo-1')).toEqual(DEFAULT_REPORT_SETTINGS);
  });

  it('model() rejects malformed options', async () => {
    const { h } = await handlers();
    expect(() => h.model('summary')).toThrow(TypeError);
    expect(() => h.model({ sections: 'summary' })).toThrow(TypeError);
    expect(() => h.model({ includeNames: 'yes' })).toThrow(TypeError);
  });

  it('model() without an open repo or database is unavailable with "Analyse a repository first."', async () => {
    const { h } = await handlers({ repo: null, withDb: false });
    const m = h.model();
    expect(m.available).toBe(false);
    expect(m.reason).toBe('Analyse a repository first.');
    for (const key of REPORT_SECTION_KEYS) expect(m.availability.find((a) => a.key === key).available).toBe(false);
  });

  it('getSettings / setSettings read and save the open repo\'s choice', async () => {
    const { h, reportSettings } = await handlers({ withDb: false });
    expect(h.getSettings()).toEqual(DEFAULT_REPORT_SETTINGS);
    expect(h.setSettings({ sections: ['risks'], includeNames: true })).toEqual({ ok: true, settings: { sections: ['risks'], includeNames: true } });
    expect(reportSettings.get('repo-1')).toEqual({ sections: ['risks'], includeNames: true });
    expect(h.setSettings({ sections: ['bogus'] })).toMatchObject({ ok: false });
  });

  it('getSettings is null and setSettings fails with no repo open', async () => {
    const { h } = await handlers({ repo: null, withDb: false });
    expect(h.getSettings()).toBeNull();
    expect(h.setSettings({ includeNames: true })).toEqual({ ok: false, message: 'No repository is open.' });
  });
});
