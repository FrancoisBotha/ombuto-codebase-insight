// XLAP-024 (epic 41 §3.7, FR-213): the developer setting that reveals `audit`
// findings, marked unverified, for labelling only. App-wide, persisted with
// electron-store, off by default and when corrupt; the main process reads it
// for every anti-pattern finding query.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createSettingsStore,
  openSettingsStore,
  DEFAULT_SHOW_AUDIT_FINDINGS,
  SHOW_AUDIT_FINDINGS_LABEL,
} from '../../../src/main/settings/settingsStore.js';
import { getAntipatternFindings, includeAuditFor } from '../../../src/main/queries/antipatternQueries.js';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { makeTempDb, seedCommit, COMMIT_A } from './queries/seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

describe('Show unverified findings (developer setting)', () => {
  it('is labelled and defaults to off', () => {
    expect(SHOW_AUDIT_FINDINGS_LABEL).toMatch(/unverified/i);
    expect(DEFAULT_SHOW_AUDIT_FINDINGS).toBe(false);
    expect(createSettingsStore({ store: memoryStore() }).getShowAuditFindings()).toBe(false);
  });

  it('stores and returns a boolean and refuses anything else', () => {
    const backing = memoryStore();
    const settings = createSettingsStore({ store: backing });
    expect(settings.setShowAuditFindings(true)).toBe(true);
    expect(settings.getShowAuditFindings()).toBe(true);
    expect(backing.data.showAuditFindings).toBe(true);
    expect(() => settings.setShowAuditFindings('yes')).toThrow(TypeError);
    expect(settings.getShowAuditFindings()).toBe(true);
  });

  it('falls back to off when the stored value is corrupt', () => {
    expect(createSettingsStore({ store: memoryStore({ showAuditFindings: 'on' }) }).getShowAuditFindings()).toBe(false);
  });

  it('persists across a reopen', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-settings-'));
    try {
      const first = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(first.getShowAuditFindings()).toBe(false);
      first.setShowAuditFindings(true);
      const reopened = await openSettingsStore({ cwd, name: 'settings-test' });
      expect(reopened.getShowAuditFindings()).toBe(true);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('includeAuditFor: the finding queries follow the developer setting', () => {
  let ctx;
  afterEach(() => ctx?.cleanup());

  it('is on only when the setting is on (or a caller explicitly asks)', () => {
    expect(includeAuditFor(false)).toBe(false);
    expect(includeAuditFor(undefined, {})).toBe(false);
    expect(includeAuditFor('true', { includeAudit: 'true' })).toBe(false);
    expect(includeAuditFor(true)).toBe(true);
    expect(includeAuditFor(false, { includeAudit: true })).toBe(true);
  });

  it('makes the finding query include audit findings, flagged unverified, only with the setting on', () => {
    ctx = makeTempDb();
    const { db } = ctx;
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', content: 'x\n' }] });
    const add = db.prepare(
      `INSERT INTO metric_antipattern_finding (commit_sha, path, start_line, end_line, rule_id, theme, category, language,
         severity, maturity, confidence, evidence, entry_points_reached, reach, symbol_id, fingerprint, suppressed, suppression)
       VALUES (?, 'src/a.js', ?, ?, 'logic/duplicate-condition', 'logic', 'correctness', 'javascript', 'warning', ?, 'high',
         '[]', 0, 'none', NULL, ?, 0, NULL)`,
    );
    add.run(COMMIT_A, 1, 1, 'default', 'fp-default');
    add.run(COMMIT_A, 2, 2, 'audit', 'fp-audit');

    const settings = createSettingsStore({ store: memoryStore() });
    const read = () => getAntipatternFindings(db, COMMIT_A, { includeAudit: includeAuditFor(settings.getShowAuditFindings()) });

    const off = read();
    expect(off.includeAudit).toBe(false);
    expect(off.findings.map((f) => f.fingerprint)).toEqual(['fp-default']);

    settings.setShowAuditFindings(true);
    const on = read();
    expect(on.includeAudit).toBe(true);
    expect(on.findings.map((f) => [f.fingerprint, f.unverified])).toEqual([
      ['fp-default', false],
      ['fp-audit', true],
    ]);
  });
});

describe('wiring', () => {
  it('has settings and rule-health channels', () => {
    expect(IPC.SETTINGS_SHOW_AUDIT_FINDINGS_GET).toBe('settings:show-audit-findings:get');
    expect(IPC.SETTINGS_SHOW_AUDIT_FINDINGS_SET).toBe('settings:show-audit-findings:set');
    expect(IPC.ANTIPATTERN_RULE_HEALTH).toBe('antipatterns:rule-health');
    const header = read('src/shared/ipcChannels.js');
    expect(header).toMatch(/^\/\/\s+SETTINGS_SHOW_AUDIT_FINDINGS_GET\b/m);
    expect(header).toMatch(/^\/\/\s+ANTIPATTERN_RULE_HEALTH\b/m);
  });

  it('main reads the setting for every anti-pattern finding query and for rule health', () => {
    const main = read('src/main/main.js');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_SHOW_AUDIT_FINDINGS_GET,[^\n]*settings\.getShowAuditFindings\(\)/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_SHOW_AUDIT_FINDINGS_SET,[^\n]*settings\.setShowAuditFindings\(/);
    for (const ch of ['ANTIPATTERN_STATS', 'ANTIPATTERN_FINDINGS', 'ANTIPATTERN_GROUPS', 'ANTIPATTERN_RULE_HEALTH']) {
      const at = main.indexOf(`ipcMain.handle(IPC.${ch},`);
      expect(at, ch).toBeGreaterThan(-1);
      expect(main.slice(at, at + 300), ch).toContain('auditSetting(');
    }
    expect(main).toMatch(/const auditSetting = \(options\) => includeAuditFor\(settings\?\.getShowAuditFindings\(\) === true, options\)/);
  });

  it('preload exposes the setting and rule health', () => {
    const preload = read('src/preload/preload.cjs');
    expect(preload).toContain("SETTINGS_SHOW_AUDIT_FINDINGS_GET: 'settings:show-audit-findings:get'");
    expect(preload).toContain("ANTIPATTERN_RULE_HEALTH: 'antipatterns:rule-health'");
    expect(preload).toMatch(/showAuditFindings: \(\) => ipcRenderer\.invoke\(IPC\.SETTINGS_SHOW_AUDIT_FINDINGS_GET\)/);
    expect(preload).toMatch(/setShowAuditFindings: \(enabled\) => ipcRenderer\.invoke\(IPC\.SETTINGS_SHOW_AUDIT_FINDINGS_SET, enabled\)/);
    expect(preload).toMatch(/ruleHealth: \(\) => ipcRenderer\.invoke\(IPC\.ANTIPATTERN_RULE_HEALTH\)/);
  });
});
