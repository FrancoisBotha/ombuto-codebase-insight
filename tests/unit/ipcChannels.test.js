import { describe, it, expect } from 'vitest';
import { IPC, WORKER_MSG } from '../../src/shared/ipcChannels.js';

describe('ipcChannels', () => {
  it('exposes frozen, unique channel names', () => {
    expect(Object.isFrozen(IPC)).toBe(true);
    expect(Object.isFrozen(WORKER_MSG)).toBe(true);
    const names = Object.values(IPC);
    expect(new Set(names).size).toBe(names.length);
  });

  it('defines the epic 1 renderer ↔ main channels', () => {
    const expected = [
      'GIT_CHECK',
      'REPO_OPEN_DIALOG',
      'REPO_OPEN_PATH',
      'RECENTS_LIST',
      'RECENTS_REMOVE',
      'RUN_STATUS',
      'RUN_EVENT',
      'REPO_REFRESH',
      'REPO_INFO',
      'INVENTORY',
      'FILE_TREE',
      'FILE_CONTENT',
      'FILE_SEARCH',
    ];
    for (const key of expected) expect(typeof IPC[key], key).toBe('string');
  });

  it('defines the epic 2 read-only query channels', () => {
    expect(IPC.COMPLEXITY).toBe('complexity:summary');
    expect(IPC.FILE_METRICS).toBe('files:metrics');
    expect(IPC.INVENTORY_SYMBOLS).toBe('inventory:symbols');
  });

  it('defines the settings channels for the persisted Complexity thresholds (FR-014)', () => {
    expect(IPC.SETTINGS_THRESHOLDS_GET).toBe('settings:thresholds:get');
    expect(IPC.SETTINGS_THRESHOLDS_SET).toBe('settings:thresholds:set');
  });

  it('defines the settings channels for the per-repo analysis exclusions (epic 15), documented in the header', async () => {
    expect(IPC.SETTINGS_EXCLUSIONS_GET).toBe('settings:exclusions:get');
    expect(IPC.SETTINGS_EXCLUSIONS_SET).toBe('settings:exclusions:set');
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_EXCLUSIONS_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_EXCLUSIONS_SET\b/m);
  });

  it('defines the settings channels for online dependency lookups (epic 8 FR-054), documented in the header', async () => {
    expect(IPC.SETTINGS_ONLINE_LOOKUPS_GET).toBe('settings:online-lookups:get');
    expect(IPC.SETTINGS_ONLINE_LOOKUPS_SET).toBe('settings:online-lookups:set');
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_ONLINE_LOOKUPS_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_ONLINE_LOOKUPS_SET\b/m);
    // START_RUN documents the flag the worker receives with every run.
    expect(text).toMatch(/START_RUN \{[^}]*onlineLookups/);
  });

  it('defines the epic 29 security findings channels, documented in the header (SECF-010)', async () => {
    expect(IPC.SECURITY_STATS).toBe('security:stats');
    expect(IPC.SECURITY_FINDINGS).toBe('security:findings');
    expect(IPC.SECURITY_FINDING).toBe('security:finding');
    expect(IPC.SECURITY_FILE_LINES).toBe('security:fileLines');
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['SECURITY_STATS', 'SECURITY_FINDINGS', 'SECURITY_FINDING', 'SECURITY_FILE_LINES']) {
      expect(header).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
    }
  });

  it('defines the epic 41 anti-pattern finding channels, documented in the header (XLAP-020)', async () => {
    expect(IPC.ANTIPATTERN_STATS).toBe('antipatterns:stats');
    expect(IPC.ANTIPATTERN_FINDINGS).toBe('antipatterns:findings');
    expect(IPC.ANTIPATTERN_GROUPS).toBe('antipatterns:groups');
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['ANTIPATTERN_STATS', 'ANTIPATTERN_FINDINGS', 'ANTIPATTERN_GROUPS']) {
      expect(header).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
    }
  });

  it('defines the settings channels for the secret scan switch (epic 9 FR-060), documented in the header', async () => {
    expect(IPC.SETTINGS_SECRET_SCAN_GET).toBe('settings:secret-scan:get');
    expect(IPC.SETTINGS_SECRET_SCAN_SET).toBe('settings:secret-scan:set');
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_SECRET_SCAN_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_SECRET_SCAN_SET\b/m);
    expect(text).toMatch(/START_RUN \{[^}]*secretScan/);
  });

  it('defines the epic 3 read-only history query channels', () => {
    expect(IPC.HOTSPOTS).toBe('hotspots:summary');
    expect(IPC.FILE_TIMELINE).toBe('hotspots:file-timeline');
    expect(IPC.FILE_HISTORY).toBe('files:history');
    expect(IPC.HISTORY_STATUS).toBe('history:status');
  });

  it('defines the epic 4 read-only Commit History query channels', () => {
    expect(IPC.HISTORY_STATS).toBe('history:stats');
    expect(IPC.HISTORY_HEATMAP).toBe('history:heatmap');
    expect(IPC.HISTORY_INSIGHTS).toBe('history:insights');
    expect(IPC.COMMIT_LIST).toBe('history:commits');
    expect(IPC.COMMIT_DETAIL).toBe('history:commit-detail');
  });

  it('defines the epic 5 read-only report query channels', () => {
    expect(IPC.OVERVIEW).toBe('overview:summary');
    expect(IPC.RISKS).toBe('overview:risks');
    expect(IPC.TOP_HOTSPOTS).toBe('overview:top-hotspots');
    expect(IPC.HEALTH_SCORE).toBe('report:score');
  });

  it('defines the epic 7 read-only Code Quality query channels (CQUAL-007)', () => {
    expect(IPC.QUALITY_STATS).toBe('quality:stats');
    expect(IPC.QUALITY_DUPLICATION).toBe('quality:duplication');
    expect(IPC.QUALITY_DUPLICATION_EVIDENCE).toBe('quality:duplication-evidence');
    expect(IPC.QUALITY_DEAD_CODE).toBe('quality:dead-code');
    expect(IPC.QUALITY_SMELLS).toBe('quality:smells');
    expect(IPC.QUALITY_DOCS_TODOS).toBe('quality:docs-todos');
    expect(IPC.QUALITY_UNTESTED).toBe('quality:untested');
  });

  it('defines the epic 10 models, providers and Ask channels (ASK-007), documented in the header', async () => {
    const expected = {
      MODELS_LIST: 'models:list',
      MODEL_DOWNLOAD: 'models:download',
      MODEL_DOWNLOAD_EVENT: 'models:download-event',
      MODEL_DOWNLOAD_CANCEL: 'models:download-cancel',
      MODEL_DELETE: 'models:delete',
      MODEL_SELECT: 'models:select',
      PROVIDER_SETTINGS_GET: 'providers:settings:get',
      PROVIDER_SETTINGS_SET: 'providers:settings:set',
      PROVIDER_TEST: 'providers:test',
      PROVIDER_RUNTIME_STATUS: 'providers:runtime-status',
      ASK_START: 'ask:start',
      ASK_EVENT: 'ask:event',
      ASK_CANCEL: 'ask:cancel',
      ASK_HISTORY: 'ask:history',
    };
    for (const [key, value] of Object.entries(expected)) expect(IPC[key], key).toBe(value);
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of Object.keys(expected)) expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
  });

  it('defines the epic 14 trend, re-analyse, HEAD-change and auto re-analyse channels (TREND-005), documented in the header', async () => {
    const expected = {
      TREND_HEALTH: 'trends:health',
      TREND_RISKS: 'trends:risks',
      TREND_COMPLEXITY: 'trends:complexity',
      CHANGE_SUMMARY: 'trends:change-summary',
      REPO_REANALYSE: 'repo:reanalyse',
      HEAD_CHANGED_EVENT: 'repo:head-changed',
      SETTINGS_AUTO_REANALYSE_GET: 'settings:auto-reanalyse:get',
      SETTINGS_AUTO_REANALYSE_SET: 'settings:auto-reanalyse:set',
    };
    for (const [key, value] of Object.entries(expected)) expect(IPC[key], key).toBe(value);
    const fs = await import('node:fs');
    const text = fs.readFileSync(new URL('../../src/shared/ipcChannels.js', import.meta.url), 'utf8');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of Object.keys(expected)) expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));

    // main registers every invoke channel and pushes HEAD_CHANGED_EVENT on window focus.
    const main = fs.readFileSync(new URL('../../src/main/main.js', import.meta.url), 'utf8');
    for (const key of Object.keys(expected).filter((k) => k !== 'HEAD_CHANGED_EVENT')) {
      expect(main, key).toMatch(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
    }
    expect(main).toMatch(/IPC\.HEAD_CHANGED_EVENT/);
    expect(main).toMatch(/browser-window-focus/);
  });

  it('keeps renderer channels distinct from worker message types', () => {
    const ipc = new Set(Object.values(IPC));
    for (const msg of Object.values(WORKER_MSG)) expect(ipc.has(msg), msg).toBe(false);
  });
});
