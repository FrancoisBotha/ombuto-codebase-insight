// Extract files → raw_entry_point / raw_route, Transform → metric_entry_point,
// metric_entry_point_cap and metric_entry_point_user (FLOW-002, epic 27
// FR-167) on a small JS fixture repo: a package.json main, an Express route,
// a test file, exported functions with and without callers, a vendored file,
// and user entry points passed with the run (START_RUN.userEntryPoints).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { PUBLIC_API_CAP } from '../../../src/worker/transform/entryPoints.js';

const lines = (...l) => `${l.join('\n')}\n`;

const FILES = {
  'package.json': JSON.stringify({ name: 'fx', main: 'src/index.js', dependencies: { express: '^4.0.0' } }, null, 2),
  'src/index.js': lines(
    "import express from 'express';",
    "import { listUsers } from './users.js';",
    'const app = express();',
    "app.get('/users', listUsers);",
    'export default app;',
  ),
  'src/users.js': lines("import { query } from './db.js';", 'export function listUsers(req, res) {', '  res.json(query());', '}'),
  'src/db.js': lines(
    'export function query() {',
    '  return [];',
    '}',
    'export function unusedApi() {',
    '  return helper();',
    '}',
    'function helper() {',
    '  return 1;',
    '}',
  ),
  'src/users.test.js': lines("import { listUsers } from './users.js';", "test('lists', () => {", '  listUsers();', '});'),
  'vendor/lib/x.js': lines('export function vend() {', '  return 1;', '}'),
};

describe('metric_entry_point through the pipeline (FLOW-002)', () => {
  const h = { results: [], runs: [] };

  const run = (userEntryPoints) => {
    let result = null;
    const out = runPipeline({
      db: h.db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: h.grammars }) },
        {
          id: 'transform',
          label: 'Transform',
          run: (ctx) => {
            result = transformCommit(ctx);
            return result;
          },
        },
      ],
      post: (e) => h.events.push(e),
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.head, branch: 'main', userEntryPoints },
      retention: false,
    });
    expect(out.status, out.error).toBe('done');
    h.results.push(result);
    return result;
  };

  const entries = () =>
    h.db
      .prepare('SELECT entry_id, kind, rule, label, path, line, symbol_id, source, reach_files FROM metric_entry_point WHERE commit_sha = ? ORDER BY entry_id')
      .all(h.head);
  const symbolIds = () => h.db.prepare('SELECT id FROM raw_symbol ORDER BY id').all().map((r) => r.id);

  beforeAll(async () => {
    h.events = [];
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-entry-'));
    h.git = simpleGit(h.dir);
    await h.git.init();
    await h.git.addConfig('user.email', 'test@example.com');
    await h.git.addConfig('user.name', 'Test');
    await h.git.addConfig('core.autocrlf', 'false');
    for (const [rel, content] of Object.entries(FILES)) {
      fs.mkdirSync(path.join(h.dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, rel), content);
    }
    await h.git.raw(['add', '-f', '--', '.']);
    await h.git.commit('fixture');
    h.head = (await h.git.revparse(['HEAD'])).trim();
    h.grammars = await loadGrammars({ languages: ['javascript'] });
    h.userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    h.db = openInsightDb(h.dir, { userDataPath: h.userDataPath });
  });

  afterAll(() => {
    if (h.db?.open) h.db.close();
    if (h.userDataPath) fs.rmSync(h.userDataPath, { recursive: true, force: true });
    if (h.dir) fs.rmSync(h.dir, { recursive: true, force: true });
  });

  it('combines the package.json main, the HTTP route, the test file and the public API fallback', () => {
    run([]);
    h.first = entries();
    h.firstSymbols = symbolIds();
    const rows = h.first;
    expect(rows.find((r) => r.source === 'raw_entry_point')).toMatchObject({ kind: 'main', rule: 'package_main', path: 'src/index.js', symbol_id: null });
    expect(rows.find((r) => r.source === 'raw_route')).toMatchObject({ kind: 'http_route', rule: 'express', label: 'GET /users', path: 'src/index.js' });
    expect(rows.find((r) => r.source === 'test')).toMatchObject({ kind: 'test', rule: 'test_file', path: 'src/users.test.js' });
    const publicApi = rows.filter((r) => r.source === 'public_api').map((r) => r.label);
    expect(publicApi).toContain('unusedApi');
    // query is called by listUsers; helper is not exported; vendored files give nothing.
    expect(publicApi).not.toContain('query');
    expect(publicApi).not.toContain('helper');
    expect(rows.some((r) => r.path.startsWith('vendor/'))).toBe(false);
    for (const r of rows) expect(r.reach_files, r.entry_id).toBeGreaterThanOrEqual(1);
    expect(h.db.prepare('SELECT source, cap_limit, candidates, kept FROM metric_entry_point_cap WHERE commit_sha = ?').all(h.head)).toEqual([
      { source: 'public_api', cap_limit: PUBLIC_API_CAP, candidates: publicApi.length, kept: publicApi.length },
    ]);
    expect(h.results.at(-1).stats.entryPoints).toMatchObject({ total: rows.length });
  });

  it('applies user entry points from the run, keeping unknown ones as unresolved, without a rebuild', () => {
    run(['src/db.js#unusedApi', 'src/missing.js', 'src/db.js#nothing']);
    const rows = entries();
    expect(rows.filter((r) => r.source === 'user').map((r) => [r.kind, r.rule, r.label, r.path])).toEqual([
      ['user', 'user_symbol', 'src/db.js#unusedApi', 'src/db.js'],
    ]);
    // Reached by a user entry point now, so no longer public API.
    expect(rows.filter((r) => r.source === 'public_api').map((r) => r.label)).not.toContain('unusedApi');
    expect(
      h.db.prepare('SELECT spec, position, status FROM metric_entry_point_user WHERE commit_sha = ? ORDER BY position').all(h.head),
    ).toEqual([
      { spec: 'src/db.js#unusedApi', position: 0, status: 'resolved' },
      { spec: 'src/missing.js', position: 1, status: 'unknown_path' },
      { spec: 'src/db.js#nothing', position: 2, status: 'unknown_symbol' },
    ]);
    // Only Transform's output changed: the extracted symbols are the same rows.
    expect(symbolIds()).toEqual(h.firstSymbols);
    const started = h.events.filter((e) => e.type === 'run:started' || e.rebuildReason !== undefined).at(-1);
    expect(started?.rebuildReason ?? null).toBeNull();
  });

  it('keeps entry ids stable across runs', () => {
    run([]);
    expect(entries()).toEqual(h.first);
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM metric_entry_point_user WHERE commit_sha = ?').get(h.head).n).toBe(0);
  });
});
