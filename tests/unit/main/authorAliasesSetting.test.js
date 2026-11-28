// AUTHID-009 (epic 46 FR-228): the per-repository author aliases, stored in
// main's electron-store (the author-aliases file, keyed by repoId), read and
// saved over SETTINGS_AUTHOR_ALIASES_GET / _SET, the preload bridge and
// insightData, with a third channel (SETTINGS_AUTHOR_IDENTITIES) for the
// Contributors section: the current identities, their members, kinds, commit
// counts and merge rules, and the suggested same-name merges. Saving never
// rebuilds: the aliases go to every run as START_RUN.authorAliases and the
// SET answer says a re-analysis is needed. Forget repository removes them.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC } from '../../../src/shared/ipcChannels.js';
import { createAuthorAliasesStore, openAuthorAliasesStore } from '../../../src/main/settings/authorAliasesStore.js';
import { createAuthorAliasesHandlers } from '../../../src/main/settings/authorAliasesIpc.js';
import { getAuthorIdentities } from '../../../src/main/queries/authorIdentityQueries.js';
import { createRepoForget } from '../../../src/main/repo/repoForget.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, seedHistory, COMMIT_A } from './queries/seedInsightDb.js';
import {
  getAuthorAliases,
  saveAuthorAliases,
  getAuthorIdentities as getAuthorIdentities_,
} from '../../../src/renderer/data/insightData.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO_A = 'a'.repeat(32);
const REPO_B = 'b'.repeat(32);
const A = { name: 'Kyohei Fukuda', email: 'kyoheif@example.com' };
const B = { name: 'Kyohei Fukuda', email: 'kyohei@work.example' };
const C = { name: 'ci-runner', email: 'ci@example.com' };

function memoryStore(initial = {}) {
  const data = { ...initial };
  return { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v), data };
}

function sha(n) {
  return n.toString(16).padStart(40, '0');
}

describe('author aliases store', () => {
  it('needs a get/set store', () => {
    expect(() => createAuthorAliasesStore({})).toThrow(TypeError);
    expect(() => createAuthorAliasesStore()).toThrow(TypeError);
  });

  it('sets and gets the list per repo, normalised, [] when unset; an empty list removes the entry', () => {
    const mem = memoryStore();
    const s = createAuthorAliasesStore({ store: mem });
    expect(s.get(REPO_A)).toEqual([]);
    expect(s.set(REPO_A, [{ authors: [A, B, A] }, { authors: [C], kind: 'bot', standalone: false }])).toEqual([
      { authors: [A, B] },
      { authors: [C], kind: 'bot' },
    ]);
    expect(s.get(REPO_A)).toEqual([{ authors: [A, B] }, { authors: [C], kind: 'bot' }]);
    expect(s.get(REPO_B)).toEqual([]);
    expect(mem.data.authorAliases[REPO_A]).toHaveLength(2);
    expect(s.set(REPO_A, [])).toEqual([]);
    expect(Object.hasOwn(mem.data.authorAliases, REPO_A)).toBe(false);
  });

  it('rejects an invalid list or repoId, storing nothing', () => {
    const s = createAuthorAliasesStore({ store: memoryStore() });
    expect(() => s.set(REPO_A, [{ authors: [C], kind: 'robot' }])).toThrow(TypeError);
    expect(() => s.set(REPO_A, 'x')).toThrow(TypeError);
    expect(() => s.set('', [{ authors: [A, B] }])).toThrow(TypeError);
    expect(s.get(REPO_A)).toEqual([]);
  });

  it('reads a corrupt stored value as [] and drops corrupt entries', () => {
    expect(createAuthorAliasesStore({ store: memoryStore({ authorAliases: 'oops' }) }).get(REPO_A)).toEqual([]);
    const s = createAuthorAliasesStore({ store: memoryStore({ authorAliases: { [REPO_A]: [{ authors: [A, B] }, 5, { authors: [] }] } }) });
    expect(s.get(REPO_A)).toEqual([{ authors: [A, B] }]);
  });

  it('remove(repoId) deletes the entry; it is a no-op when there is none', () => {
    const s = createAuthorAliasesStore({ store: memoryStore() });
    s.set(REPO_A, [{ authors: [A, B] }]);
    s.set(REPO_B, [{ authors: [C], kind: 'bot' }]);
    s.remove(REPO_A);
    s.remove(REPO_A);
    expect(s.get(REPO_A)).toEqual([]);
    expect(s.get(REPO_B)).toEqual([{ authors: [C], kind: 'bot' }]);
  });

  it('persists across restarts in its own author-aliases file', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-authid009-'));
    try {
      (await openAuthorAliasesStore({ cwd })).set(REPO_A, [{ authors: [A, B], kind: 'human' }]);
      expect((await openAuthorAliasesStore({ cwd })).get(REPO_A)).toEqual([{ authors: [A, B], kind: 'human' }]);
      expect(fs.readdirSync(cwd)).toEqual(['author-aliases.json']);
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true });
    }
  });
});

describe('author aliases IPC handlers', () => {
  const setup = ({ repo = { repoId: REPO_A }, identities = () => null } = {}) => {
    const store = createAuthorAliasesStore({ store: memoryStore() });
    const handlers = createAuthorAliasesHandlers({ authorAliases: store, currentRepo: () => repo, readIdentities: identities });
    return { store, handlers };
  };

  it('needs the store, currentRepo and readIdentities', () => {
    const store = createAuthorAliasesStore({ store: memoryStore() });
    expect(() => createAuthorAliasesHandlers({})).toThrow(TypeError);
    expect(() => createAuthorAliasesHandlers({ authorAliases: store })).toThrow(TypeError);
    expect(() => createAuthorAliasesHandlers({ authorAliases: store, currentRepo: () => null })).toThrow(TypeError);
  });

  it('returns null / an error with no repo open', () => {
    const { handlers } = setup({ repo: null });
    expect(handlers.get()).toBeNull();
    expect(handlers.set([{ authors: [A, B] }])).toEqual({ ok: false, message: expect.any(String) });
    expect(handlers.identities()).toBeNull();
  });

  it('gets and saves the open repo list; a save never rebuilds and says a re-analysis is needed', () => {
    const { handlers, store } = setup();
    expect(handlers.get()).toEqual({ aliases: [] });
    expect(handlers.set([{ authors: [A, B] }])).toEqual({ ok: true, aliases: [{ authors: [A, B] }], pending: true });
    expect(store.get(REPO_A)).toEqual([{ authors: [A, B] }]);
    expect(handlers.get()).toEqual({ aliases: [{ authors: [A, B] }] });
  });

  it('returns the validation message for an invalid list, storing nothing', () => {
    const { handlers, store } = setup();
    expect(handlers.set([{ authors: [C], kind: 'robot' }])).toEqual({ ok: false, message: expect.stringMatching(/kind/i) });
    expect(store.get(REPO_A)).toEqual([]);
  });

  it('identities() returns the saved aliases with the analysis identities and suggestions', () => {
    const data = { identities: [{ identityId: 1 }], suggestions: [{ name: 'a b', identityIds: [1, 2] }] };
    const { handlers, store } = setup({ identities: () => data });
    store.set(REPO_A, [{ authors: [A, B] }]);
    expect(handlers.identities()).toEqual({ aliases: [{ authors: [A, B] }], ...data });
    // No analysis yet (no database): empty lists.
    const none = setup({ identities: () => null }).handlers;
    expect(none.identities()).toEqual({ aliases: [], identities: [], suggestions: [] });
  });
});

describe('getAuthorIdentities (the Contributors section data)', () => {
  let t;
  let db;
  const ids = {};
  const AUTHORS = [
    { key: 'handDot', name: 'hand-dot', email: 'kyoheif@example.com', commits: 4 },
    { key: 'kyoheiMain', name: 'Kyohei Fukuda', email: 'kyoheif@example.com', commits: 3 },
    { key: 'kyoheiWork', name: 'Kyohei Fukuda', email: 'kyohei@work.example', commits: 2 },
    { key: 'cursor', name: 'Cursor Agent', email: 'cursoragent@cursor.com', commits: 1 },
  ];

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/app.js', lines: 3 }], runStatus: null });
    const commits = [];
    let n = 1;
    for (const a of AUTHORS) {
      for (let i = 0; i < a.commits; i++) {
        commits.push({ sha: sha(n), parents: n > 1 ? [sha(n - 1)] : [], committedAt: n * 100, author: a.name, email: a.email, subject: `c${n}` });
        n++;
      }
    }
    commits.push({ sha: COMMIT_A, parents: [sha(n - 1)], committedAt: n * 100, author: 'hand-dot', email: 'kyoheif@example.com', subject: 'head' });
    seedHistory(db, commits);
    for (const a of AUTHORS) ids[a.key] = db.prepare('SELECT id FROM raw_author WHERE name = ? AND email = ?').get(a.name, a.email).id;
  });

  afterEach(() => t.cleanup());

  const run = (authorAliases) =>
    runPipeline({
      db,
      stages: [{ id: 'extract_history', label: 'Extract history', run: () => 0 }, transformStage],
      startRun: { repoPath: t.repoPath, repoId: REPO_A, headSha: COMMIT_A, branch: 'main', ...(authorAliases ? { authorAliases } : {}) },
      retention: false,
    });

  it('returns empty lists before any Transform wrote metric_author', () => {
    expect(getAuthorIdentities(db)).toEqual({ identities: [], suggestions: [] });
  });

  it('lists identities with members, kinds, commit counts and merge rules, plus suggestMerges output', () => {
    expect(run().status).toBe('done');
    const out = getAuthorIdentities(db);
    const maintainer = Math.min(ids.handDot, ids.kyoheiMain);
    expect(out.identities).toEqual([
      {
        identityId: maintainer,
        displayName: 'hand-dot',
        kind: 'human',
        commitCount: 8,
        members: [
          { authorId: ids.handDot, name: 'hand-dot', email: 'kyoheif@example.com', mailmapName: null, mailmapEmail: null, commitCount: 5, mergeRule: 'email' },
          { authorId: ids.kyoheiMain, name: 'Kyohei Fukuda', email: 'kyoheif@example.com', mailmapName: null, mailmapEmail: null, commitCount: 3, mergeRule: 'email' },
        ],
      },
      {
        identityId: ids.kyoheiWork,
        displayName: 'Kyohei Fukuda',
        kind: 'human',
        commitCount: 2,
        members: [{ authorId: ids.kyoheiWork, name: 'Kyohei Fukuda', email: 'kyohei@work.example', mailmapName: null, mailmapEmail: null, commitCount: 2, mergeRule: 'none' }],
      },
      {
        identityId: ids.cursor,
        displayName: 'Cursor Agent',
        kind: 'agent',
        commitCount: 1,
        members: [{ authorId: ids.cursor, name: 'Cursor Agent', email: 'cursoragent@cursor.com', mailmapName: null, mailmapEmail: null, commitCount: 1, mergeRule: 'none' }],
      },
    ]);
    expect(out.suggestions).toEqual([{ name: 'kyohei fukuda', identityIds: [maintainer, ids.kyoheiWork].sort((a, b) => a - b) }]);
  });

  it('startRun.authorAliases reach Transform resolved to author ids by (name, email)', () => {
    expect(run([{ authors: [B, A] }, { authors: [{ name: 'Cursor Agent', email: 'cursoragent@cursor.com' }], kind: 'human' }]).status).toBe('done');
    const out = getAuthorIdentities(db);
    expect(out.identities).toHaveLength(2);
    const maintainer = out.identities[0];
    expect(maintainer.members.map((m) => m.authorId).sort((a, b) => a - b)).toEqual([ids.handDot, ids.kyoheiMain, ids.kyoheiWork].sort((a, b) => a - b));
    expect(maintainer.members.find((m) => m.authorId === ids.kyoheiWork).mergeRule).toBe('alias');
    expect(out.identities[1]).toMatchObject({ identityId: ids.cursor, kind: 'human' });
    expect(out.suggestions).toEqual([]);
  });

  it('an alias naming a record git never wrote is ignored', () => {
    expect(run([{ authors: [A, { name: 'Nobody', email: 'n@example.com' }] }]).status).toBe('done');
    expect(getAuthorIdentities(db).identities).toHaveLength(3);
  });

  it('a malformed startRun.authorAliases is ignored, not fatal', () => {
    expect(run('oops').status).toBe('done');
    expect(getAuthorIdentities(db).identities).toHaveLength(3);
  });
});

describe('Forget repository removes the author aliases', () => {
  it('forgetRepo calls the aliases store remove(repoId)', async () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-authid009-forget-'));
    try {
      fs.mkdirSync(path.join(userDataPath, 'repos', REPO_A), { recursive: true });
      const authorAliases = createAuthorAliasesStore({ store: memoryStore() });
      authorAliases.set(REPO_A, [{ authors: [A, B] }]);
      authorAliases.set(REPO_B, [{ authors: [A, B] }]);
      const forget = createRepoForget({
        userDataPath,
        recents: { remove: async () => {} },
        stores: { authorAliases },
        isRunning: () => false,
      });
      expect(await forget.forgetRepo(REPO_A)).toEqual({ ok: true });
      expect(authorAliases.get(REPO_A)).toEqual([]);
      expect(authorAliases.get(REPO_B)).toEqual([{ authors: [A, B] }]);
    } finally {
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });
});

describe('author aliases renderer data functions', () => {
  afterEach(() => {
    globalThis.window = undefined;
  });

  it('getAuthorAliases resolves the bridge answer, null without a bridge or on an IPC error', async () => {
    globalThis.window = { insight: { settings: { authorAliases: vi.fn(async () => ({ aliases: [{ authors: [A, B] }] })) } } };
    expect(await getAuthorAliases()).toEqual({ aliases: [{ authors: [A, B] }] });
    globalThis.window = { insight: { settings: { authorAliases: vi.fn(async () => Promise.reject(new Error('x'))) } } };
    expect(await getAuthorAliases()).toBeNull();
    globalThis.window = undefined;
    expect(await getAuthorAliases()).toBeNull();
  });

  it('saveAuthorAliases passes the list and returns the result; an error result without a bridge', async () => {
    const setAuthorAliases = vi.fn(async (list) => ({ ok: true, aliases: list, pending: true }));
    globalThis.window = { insight: { settings: { setAuthorAliases } } };
    expect(await saveAuthorAliases([{ authors: [A, B] }])).toEqual({ ok: true, aliases: [{ authors: [A, B] }], pending: true });
    expect(setAuthorAliases).toHaveBeenCalledWith([{ authors: [A, B] }]);
    globalThis.window = { insight: { settings: { setAuthorAliases: vi.fn(async () => Promise.reject(new Error('boom'))) } } };
    expect(await saveAuthorAliases([])).toEqual({ ok: false, message: expect.stringMatching(/boom/) });
    globalThis.window = undefined;
    expect(await saveAuthorAliases([])).toMatchObject({ ok: false });
  });

  it('getAuthorIdentities resolves the bridge answer, null without a bridge', async () => {
    const data = { aliases: [], identities: [], suggestions: [] };
    globalThis.window = { insight: { settings: { authorIdentities: vi.fn(async () => data) } } };
    expect(await getAuthorIdentities_()).toEqual(data);
    globalThis.window = undefined;
    expect(await getAuthorIdentities_()).toBeNull();
  });
});

describe('author aliases wiring (text contracts)', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

  it('defines the IPC channels, in the preload copy too, and documents them in the ipcChannels header', () => {
    expect(IPC.SETTINGS_AUTHOR_ALIASES_GET).toBe('settings:author-aliases:get');
    expect(IPC.SETTINGS_AUTHOR_ALIASES_SET).toBe('settings:author-aliases:set');
    expect(IPC.SETTINGS_AUTHOR_IDENTITIES).toBe('settings:author-identities');
    const text = read('src/shared/ipcChannels.js');
    const header = text.slice(0, text.indexOf('export const IPC'));
    expect(header).toMatch(/^\/\/\s+SETTINGS_AUTHOR_ALIASES_GET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_AUTHOR_ALIASES_SET\b/m);
    expect(header).toMatch(/^\/\/\s+SETTINGS_AUTHOR_IDENTITIES\b/m);
    expect(text).toMatch(/authorAliases\?/);
    const preload = read('src/preload/preload.cjs');
    expect(preload).toMatch(/SETTINGS_AUTHOR_ALIASES_GET: 'settings:author-aliases:get'/);
    expect(preload).toMatch(/SETTINGS_AUTHOR_ALIASES_SET: 'settings:author-aliases:set'/);
    expect(preload).toMatch(/SETTINGS_AUTHOR_IDENTITIES: 'settings:author-identities'/);
  });

  it('exposes the bridge functions, handles the channels in main, passes the aliases to every run and to Forget', () => {
    const preload = read('src/preload/preload.cjs');
    expect(preload).toMatch(/authorAliases:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_AUTHOR_ALIASES_GET\)/);
    expect(preload).toMatch(/setAuthorAliases:\s*\(aliases\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_AUTHOR_ALIASES_SET, aliases\)/);
    expect(preload).toMatch(/authorIdentities:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.SETTINGS_AUTHOR_IDENTITIES\)/);
    const main = read('src/main/main.js');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_AUTHOR_ALIASES_GET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_AUTHOR_ALIASES_SET/);
    expect(main).toMatch(/ipcMain\.handle\(IPC\.SETTINGS_AUTHOR_IDENTITIES/);
    expect(main).toMatch(/authorAliases:\s*authorAliases\.get\(msg\.repoId\)/);
    const forgetStores = main.slice(main.indexOf('configureRepoForget({'));
    expect(forgetStores.slice(0, forgetStores.indexOf('isRunning'))).toMatch(/\bauthorAliases,/);
    expect(read('src/worker/pipeline.js')).toMatch(/authorAliases/);
  });
});
