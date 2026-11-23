// DBTAB-001 (epic 37, FR-204, NFR-071): the read-only database inventory.
// Fixture userData folders hold real insight.db files built with
// openInsightDb, then edited to the state under test; the inventory must read
// them without migrating, writing or creating anything.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { openInsightDb, repoId, insightDbPath, repoDataDir, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';
import { EXTRACTOR_VERSION } from '../../../src/worker/extractVersion.js';
import {
  listDatabases,
  databaseStats,
  readDatabaseStats,
  isRepoIdFolderName,
  DATABASE_STATES,
} from '../../../src/main/repo/databaseInventory.js';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

let tmp;
let userDataPath;

function makeRepoFolder(name) {
  const dir = path.join(tmp, 'checkouts', name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Builds a real insight.db for `repoPath` and applies `edit(db)` to it, the
 * way a database left by an older (or newer) build would look.
 */
function seedDb(repoPath, { snapshots = 1, runs = 1, finishedAt = 1_700_000_000, extract = EXTRACTOR_VERSION, edit } = {}) {
  const db = openInsightDb(repoPath, { userDataPath });
  try {
    const snap = db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < snapshots; i++) snap.run(`sha${i}`, 'main', 1_600_000_000 + i, 1_600_000_100 + i);
    const run = db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < runs; i++) run.run('sha0', finishedAt - 100 + i, finishedAt - 50 + i, 'done');
    if (runs > 0) run.run('sha0', finishedAt + 10, null, 'failed');
    if (extract !== null) {
      db.prepare("INSERT INTO schema_meta (key, value) VALUES ('extract_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(extract);
    }
    edit?.(db);
  } finally {
    db.close();
  }
  return repoId(repoPath);
}

function setSchemaVersion(version) {
  return (db) => db.prepare("UPDATE schema_meta SET value = ? WHERE key = 'schema_version'").run(String(version));
}

function snapshotFolder(dir) {
  const out = {};
  for (const name of fs.readdirSync(dir).sort()) {
    out[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex');
  }
  return out;
}

function readMetaDirect(dbFile) {
  // Reads schema_meta off a *copy* so the check itself cannot touch the original.
  const copy = path.join(tmp, `copy-${crypto.randomUUID()}.db`);
  fs.copyFileSync(dbFile, copy);
  const db = new Database(copy);
  try {
    return Object.fromEntries(db.prepare('SELECT key, value FROM schema_meta').all().map((r) => [r.key, r.value]));
  } finally {
    db.close();
  }
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-dbinv-'));
  userDataPath = path.join(tmp, 'userData');
  fs.mkdirSync(path.join(userDataPath, 'repos'), { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('isRepoIdFolderName', () => {
  it('accepts exactly 32 lowercase hex characters', () => {
    expect(isRepoIdFolderName('0123456789abcdef0123456789abcdef')).toBe(true);
    expect(isRepoIdFolderName('0123456789abcdef0123456789abcde')).toBe(false);
    expect(isRepoIdFolderName('0123456789abcdef0123456789abcdef0')).toBe(false);
    expect(isRepoIdFolderName('0123456789abcdef0123456789abcdeg')).toBe(false);
    expect(isRepoIdFolderName('..')).toBe(false);
    expect(isRepoIdFolderName('tmp')).toBe(false);
  });
});

describe('listDatabases: the scan', () => {
  it('lists only folders under <userData>/repos named with a 32-hex repo id', async () => {
    const repo = makeRepoFolder('alpha');
    const id = seedDb(repo);
    const reposDir = path.join(userDataPath, 'repos');
    fs.mkdirSync(path.join(reposDir, 'not-a-repo-id'));
    fs.mkdirSync(path.join(reposDir, '0123456789abcdef'));
    fs.mkdirSync(path.join(reposDir, `${'a'.repeat(32)}x`));
    fs.writeFileSync(path.join(reposDir, 'b'.repeat(32)), 'a file, not a folder');
    fs.writeFileSync(path.join(reposDir, 'stray.txt'), 'x');

    const result = await listDatabases({ userDataPath, recents: [] });
    expect(result.databases.map((d) => d.repoId)).toEqual([id]);
  });

  it('returns an empty list when the repos folder does not exist', async () => {
    fs.rmSync(path.join(userDataPath, 'repos'), { recursive: true });
    const result = await listDatabases({ userDataPath, recents: [] });
    expect(result.databases).toEqual([]);
    expect(result.totals.databaseBytes).toBe(0);
  });
});

describe('listDatabases: entries', () => {
  it('a current, tracked database: every field, from recents and the read-only statistics', async () => {
    const repo = makeRepoFolder('alpha');
    const id = seedDb(repo, { snapshots: 3, runs: 2, finishedAt: 1_700_000_000 });
    const recents = [{ repoId: id, path: repo, displayName: 'Alpha', lastAnalysedAt: null, lastOpenedAt: '2026-01-01T00:00:00.000Z' }];

    const { databases } = await listDatabases({
      userDataPath,
      recents,
      isOpen: (r) => r === id,
      isRunning: () => false,
      withStats: true,
    });
    expect(databases).toHaveLength(1);
    const d = databases[0];
    expect(d).toMatchObject({
      repoId: id,
      name: 'Alpha',
      path: repo,
      tracked: true,
      folderExists: true,
      isOpen: true,
      isRunning: false,
      snapshotCount: 3,
      runCount: 3,
      schemaVersion: SCHEMA_VERSION,
      extractorVersion: EXTRACTOR_VERSION,
      state: 'current',
      reason: null,
    });
    // The newest *completed* run's finish time (the later failed run has no finish time).
    expect(d.lastRunFinishedAt).toBe(new Date((1_700_000_000 - 50 + 1) * 1000).toISOString());
    expect(DATABASE_STATES).toContain(d.state);
  });

  it('sizeBytes is the sum of every file in the folder, -wal and -shm included', async () => {
    const repo = makeRepoFolder('alpha');
    const id = seedDb(repo);
    const dir = repoDataDir(id, { userDataPath });
    fs.writeFileSync(path.join(dir, 'insight.db-wal'), Buffer.alloc(1234));
    fs.writeFileSync(path.join(dir, 'insight.db-shm'), Buffer.alloc(32768));
    fs.mkdirSync(path.join(dir, 'nested'));
    fs.writeFileSync(path.join(dir, 'nested', 'extra.bin'), Buffer.alloc(10));
    const expected = fs.statSync(path.join(dir, 'insight.db')).size + 1234 + 32768 + 10;

    const { databases, totals } = await listDatabases({ userDataPath, recents: [] });
    expect(databases[0].sizeBytes).toBe(expected);
    expect(totals.databaseBytes).toBe(expected);
  });

  it('an older schema with an in-place migration path reads as migrates_on_open', async () => {
    const repo = makeRepoFolder('older');
    const id = seedDb(repo, { edit: setSchemaVersion(SCHEMA_VERSION - 1) });
    const { databases } = await listDatabases({ userDataPath, recents: [{ repoId: id, path: repo, displayName: 'older' }], withStats: true });
    expect(databases[0]).toMatchObject({ state: 'migrates_on_open', schemaVersion: SCHEMA_VERSION - 1 });
    expect(databases[0].reason).toMatchObject({ kind: 'schema', from: SCHEMA_VERSION - 1, to: SCHEMA_VERSION });
  });

  it('a schema with no migration path reads as rebuilds_on_next_run, with from/to versions', async () => {
    const repo = makeRepoFolder('ancient');
    const id = seedDb(repo, { edit: setSchemaVersion(5) });
    const { databases } = await listDatabases({ userDataPath, recents: [{ repoId: id, path: repo, displayName: 'ancient' }], withStats: true });
    expect(databases[0]).toMatchObject({ state: 'rebuilds_on_next_run', schemaVersion: 5 });
    expect(databases[0].reason).toMatchObject({ kind: 'schema', from: 5, to: SCHEMA_VERSION });
  });

  it('another extractor version reads as rebuilds_on_next_run, with from/to versions', async () => {
    const repo = makeRepoFolder('extractor');
    const id = seedDb(repo, { extract: '16+security:old+egress:old' });
    const { databases } = await listDatabases({ userDataPath, recents: [{ repoId: id, path: repo, displayName: 'extractor' }], withStats: true });
    expect(databases[0]).toMatchObject({
      state: 'rebuilds_on_next_run',
      schemaVersion: SCHEMA_VERSION,
      extractorVersion: '16+security:old+egress:old',
    });
    expect(databases[0].reason).toMatchObject({ kind: 'extractor', from: '16+security:old+egress:old', to: EXTRACTOR_VERSION });
  });

  it('an unreadable file reports its size only', async () => {
    const id = 'c'.repeat(32);
    const dir = path.join(userDataPath, 'repos', id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'insight.db'), Buffer.from('this is not a sqlite database at all, just bytes'.repeat(100)));
    const before = snapshotFolder(dir);

    const { databases } = await listDatabases({ userDataPath, recents: [], withStats: true });
    const d = databases[0];
    expect(d).toMatchObject({
      repoId: id,
      state: 'unreadable',
      snapshotCount: null,
      runCount: null,
      lastRunFinishedAt: null,
      schemaVersion: null,
      extractorVersion: null,
      tracked: false,
      name: null,
      path: null,
      folderExists: null,
    });
    expect(d.sizeBytes).toBe(fs.statSync(path.join(dir, 'insight.db')).size);
    expect(snapshotFolder(dir)).toEqual(before);
  });

  it('a folder with no insight.db is unreadable, not an error', async () => {
    const id = 'd'.repeat(32);
    fs.mkdirSync(path.join(userDataPath, 'repos', id));
    const { databases } = await listDatabases({ userDataPath, recents: [], withStats: true });
    expect(databases[0]).toMatchObject({ repoId: id, state: 'unreadable', sizeBytes: 0 });
    expect(fs.readdirSync(path.join(userDataPath, 'repos', id))).toEqual([]);
  });

  it('an orphan (not in recents) takes its name and path from schema_meta repo_root', async () => {
    const repo = makeRepoFolder('orphaned');
    const id = seedDb(repo);
    const repoRoot = readMetaDirect(insightDbPath(id, { userDataPath })).repo_root;

    const { databases } = await listDatabases({ userDataPath, recents: [], withStats: true });
    expect(databases[0]).toMatchObject({
      repoId: id,
      tracked: false,
      name: 'orphaned',
      path: repoRoot,
      folderExists: true,
      state: 'current',
    });
  });

  it('a tracked repo whose folder is gone is folderExists: false', async () => {
    const repo = makeRepoFolder('gone');
    const id = seedDb(repo);
    fs.rmSync(repo, { recursive: true });
    const { databases } = await listDatabases({ userDataPath, recents: [{ repoId: id, path: repo, displayName: 'gone' }] });
    expect(databases[0]).toMatchObject({ repoId: id, tracked: true, name: 'gone', path: repo, folderExists: false });
  });

  it('reports isRunning from the worker check', async () => {
    const repo = makeRepoFolder('busy');
    const id = seedDb(repo);
    const { databases } = await listDatabases({ userDataPath, recents: [], isRunning: (r) => r === id });
    expect(databases[0]).toMatchObject({ isRunning: true, isOpen: false });
  });
});

describe('listDatabases: totals', () => {
  it('sums every database and measures <userData>/models', async () => {
    const a = seedDb(makeRepoFolder('a'));
    const b = seedDb(makeRepoFolder('b'));
    const models = path.join(userDataPath, 'models');
    fs.mkdirSync(path.join(models, 'm1'), { recursive: true });
    fs.writeFileSync(path.join(models, 'm1', 'weights.bin'), Buffer.alloc(5000));
    fs.writeFileSync(path.join(models, 'catalogue.json'), Buffer.alloc(77));

    const { databases, totals } = await listDatabases({ userDataPath, recents: [] });
    expect(databases.map((d) => d.repoId).sort()).toEqual([a, b].sort());
    expect(totals).toMatchObject({
      count: 2,
      databaseBytes: databases[0].sizeBytes + databases[1].sizeBytes,
      modelsBytes: 5077,
    });
  });

  it('models size is 0 when there is no models folder', async () => {
    const { totals } = await listDatabases({ userDataPath, recents: [] });
    expect(totals.modelsBytes).toBe(0);
  });
});

describe('list first, statistics after (a 1.3 GB file never blocks the list)', () => {
  it('without withStats, rows carry folder, size and recents data and no statistics, and no database is opened', async () => {
    const repo = makeRepoFolder('alpha');
    const id = seedDb(repo, { snapshots: 2 });
    const readStats = vi.fn();
    const { databases } = await listDatabases({
      userDataPath,
      recents: [{ repoId: id, path: repo, displayName: 'Alpha' }],
      readStats,
    });
    expect(readStats).not.toHaveBeenCalled();
    expect(databases[0]).toMatchObject({
      repoId: id,
      name: 'Alpha',
      path: repo,
      tracked: true,
      folderExists: true,
      statsLoaded: false,
      snapshotCount: null,
      runCount: null,
      lastRunFinishedAt: null,
      schemaVersion: null,
      extractorVersion: null,
      state: null,
    });
    expect(databases[0].sizeBytes).toBeGreaterThan(0);
  });

  it('databaseStats fills one row', async () => {
    const repo = makeRepoFolder('alpha');
    const id = seedDb(repo, { snapshots: 2 });
    const row = await databaseStats({ userDataPath, repoId: id, recents: [] });
    expect(row).toMatchObject({ repoId: id, statsLoaded: true, snapshotCount: 2, state: 'current', name: 'alpha' });
  });

  it('databaseStats refuses anything that is not a repo id', async () => {
    await expect(databaseStats({ userDataPath, repoId: '../escape', recents: [] })).rejects.toThrow(/repo id/i);
  });
});

describe('read-only: listing never migrates, writes or creates a file (NFR-071)', () => {
  it('an older-schema database keeps its bytes and schema_meta, and gains no -wal / -shm', async () => {
    const repo = makeRepoFolder('older');
    const id = seedDb(repo, { edit: setSchemaVersion(SCHEMA_VERSION - 1) });
    const dir = repoDataDir(id, { userDataPath });
    const dbFile = insightDbPath(id, { userDataPath });
    expect(fs.readdirSync(dir)).toEqual(['insight.db']);
    const beforeFiles = snapshotFolder(dir);
    const beforeMeta = readMetaDirect(dbFile);
    const beforeMtime = fs.statSync(dbFile).mtimeMs;

    const { databases } = await listDatabases({ userDataPath, recents: [], withStats: true });
    expect(databases[0].state).toBe('migrates_on_open');
    await databaseStats({ userDataPath, repoId: id, recents: [] });

    expect(fs.readdirSync(dir)).toEqual(['insight.db']);
    expect(snapshotFolder(dir)).toEqual(beforeFiles);
    expect(fs.statSync(dbFile).mtimeMs).toBe(beforeMtime);
    expect(readMetaDirect(dbFile)).toEqual(beforeMeta);
    expect(beforeMeta.schema_version).toBe(String(SCHEMA_VERSION - 1));
  });

  it('creates no folder for a missing repos directory', async () => {
    fs.rmSync(path.join(userDataPath, 'repos'), { recursive: true });
    await listDatabases({ userDataPath, recents: [], withStats: true });
    expect(fs.existsSync(path.join(userDataPath, 'repos'))).toBe(false);
  });

  it('readDatabaseStats reads schema_meta and counts raw_snapshot / pipeline_run only, without openInsightDb', () => {
    // Code only: the header comment explains why openInsightDb is not used.
    const src = fs
      .readFileSync(path.join(ROOT, 'src/main/repo/databaseInventory.js'), 'utf8')
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(src).not.toMatch(/openInsightDb/);
    const tables = [...src.matchAll(/\bFROM\s+(\w+)/g)].map((m) => m[1]);
    expect(new Set(tables.filter((t) => !/^sqlite_schema$/i.test(t)))).toEqual(new Set(['schema_meta', 'raw_snapshot', 'pipeline_run']));
    expect(src).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|VACUUM)\b/);
  });

  it('readDatabaseStats on a missing file returns unreadable and creates nothing', () => {
    const file = path.join(tmp, 'nope', 'insight.db');
    const stats = readDatabaseStats(file);
    expect(stats.state).toBe('unreadable');
    expect(fs.existsSync(path.dirname(file))).toBe(false);
  });
});

describe('IPC databases:list', () => {
  it('is declared in ipcChannels and the preload, and handled in main', () => {
    expect(IPC.DATABASES_LIST).toBe('databases:list');
    expect(IPC.DATABASES_STATS).toBe('databases:stats');
    const preload = fs.readFileSync(path.join(ROOT, 'src/preload/preload.cjs'), 'utf8');
    expect(preload).toMatch(/DATABASES_LIST:\s*'databases:list'/);
    expect(preload).toMatch(/DATABASES_STATS:\s*'databases:stats'/);
    expect(preload).toMatch(/databases:\s*\{[\s\S]*?list:[^\n]*IPC\.DATABASES_LIST/);
    expect(preload).toMatch(/stats:[^\n]*IPC\.DATABASES_STATS/);
    const main = fs.readFileSync(path.join(ROOT, 'src/main/main.js'), 'utf8');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.DATABASES_LIST\b/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.DATABASES_STATS\b/);
  });

  it('the preload bridge invokes the channels with narrow arguments', async () => {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    const Module = require('node:module');
    const exposed = {};
    const invoke = vi.fn(async () => ({ ok: true }));
    const electronMock = {
      contextBridge: { exposeInMainWorld: (name, api) => (exposed[name] = api) },
      ipcRenderer: { invoke, send: vi.fn(), on: vi.fn(), removeListener: vi.fn() },
      webUtils: { getPathForFile: vi.fn() },
    };
    const preloadPath = path.join(ROOT, 'src/preload/preload.cjs');
    const original = Module._load;
    Module._load = function patched(request, ...rest) {
      if (request === 'electron') return electronMock;
      return original.call(this, request, ...rest);
    };
    try {
      delete require.cache[require.resolve(preloadPath)];
      require(preloadPath);
    } finally {
      Module._load = original;
    }
    await exposed.insight.databases.list();
    await exposed.insight.databases.list({ withStats: true, extra: 'dropped' });
    await exposed.insight.databases.stats('a'.repeat(32));
    expect(invoke.mock.calls).toEqual([
      ['databases:list', {}],
      ['databases:list', { withStats: true }],
      ['databases:stats', 'a'.repeat(32)],
    ]);
  });
});
