// Extract files → Transform → metric_flow_entry_file, metric_flow_file and
// metric_flow_input (FLOW-003, epic 27 FR-168 / FR-169, NFR-053 / NFR-054)
// on a small JS fixture repo: the transform is deterministic across runs, and
// is recomputed only when its inputs (call edges, import edges, entry points,
// user entry points) change; a commit with the same inputs reuses the rows.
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

const lines = (...l) => `${l.join('\n')}\n`;

const FILES = {
  'package.json': JSON.stringify({ name: 'fx', main: 'src/index.js', dependencies: { express: '^4.0.0' } }, null, 2),
  'README.md': '# fx\n',
  'src/index.js': lines(
    "import express from 'express';",
    "import { listUsers } from './users.js';",
    'const app = express();',
    "app.get('/users', listUsers);",
    'export default app;',
  ),
  'src/users.js': lines("import { query } from './db.js';", 'export function listUsers(req, res) {', '  res.json(query());', '}'),
  'src/db.js': lines(
    "import { fmt } from './fmt.js';",
    'export function query() {',
    '  return [];',
    '}',
    'export function unusedApi() {',
    '  return fmt(helper());',
    '}',
    'function helper() {',
    '  return 1;',
    '}',
  ),
  'src/fmt.js': lines('export function fmt(x) {', '  return String(x);', '}'),
  'src/users.test.js': lines("import { listUsers } from './users.js';", "test('lists', () => {", '  listUsers();', '});'),
};

describe('metric_flow_* through the pipeline (FLOW-003)', () => {
  const h = { results: [] };

  const run = (userEntryPoints = []) => {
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
      post: () => {},
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.head, branch: 'main', userEntryPoints },
      retention: false,
    });
    expect(out.status, out.error).toBe('done');
    h.results.push(result);
    return result;
  };

  const entryFiles = (sha = h.head) =>
    h.db
      .prepare('SELECT entry_id, path, level, strong, dominated_files FROM metric_flow_entry_file WHERE commit_sha = ? ORDER BY entry_id, path')
      .all(sha);
  const flowFiles = (sha = h.head) =>
    h.db
      .prepare(
        `SELECT path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate
           FROM metric_flow_file WHERE commit_sha = ? ORDER BY path`,
      )
      .all(sha);

  beforeAll(async () => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-flow-'));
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

  it('writes one row per entry point and reached file, and per-file aggregates', () => {
    const result = run();
    const rows = entryFiles();
    const entries = h.db.prepare('SELECT entry_id, kind, path FROM metric_entry_point WHERE commit_sha = ?').all(h.head);
    expect(entries.length).toBeGreaterThan(0);
    for (const e of entries) {
      // Every entry point reaches its own file.
      expect(rows.some((r) => r.entry_id === e.entry_id && r.path === e.path), e.entry_id).toBe(true);
    }
    // The package.json main is top-level code: import-level reach down to db.js and fmt.js.
    const main = entries.find((e) => e.kind === 'main');
    const mainRows = rows.filter((r) => r.entry_id === main.entry_id);
    expect(mainRows.map((r) => r.path)).toEqual(['src/db.js', 'src/fmt.js', 'src/index.js', 'src/users.js']);
    for (const r of mainRows) expect(r.level).toBe('import');
    // unusedApi is a public API function with call edges: call-level reach into fmt.js.
    const api = entries.find((e) => e.entry_id.includes('#unusedApi'));
    expect(rows.filter((r) => r.entry_id === api.entry_id).map((r) => [r.path, r.level, r.strong])).toEqual([
      ['src/db.js', 'call', 1],
      ['src/fmt.js', 'call', 1],
    ]);
    const files = Object.fromEntries(flowFiles().map((f) => [f.path, f]));
    expect(files['src/fmt.js'].reach_prod).toBeGreaterThanOrEqual(2);
    expect(files['src/fmt.js'].reach_test).toBe(1);
    expect(JSON.parse(files['src/fmt.js'].by_kind)).toMatchObject({ main: 1, public_api: 1 });
    expect(JSON.parse(files['src/fmt.js'].by_kind).test).toBeUndefined();
    expect(files['src/users.test.js']).toMatchObject({ reach_prod: 0, reach_test: 1 });
    expect(files['README.md']).toBeUndefined();
    expect(result.stats.flowReach).toMatchObject({ recomputed: true, entryFileRows: rows.length, files: flowFiles().length });
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM metric_flow_input WHERE commit_sha = ?').get(h.head).n).toBe(1);
  });

  it('gives identical rows on a second run, without recomputing (NFR-053, NFR-054)', () => {
    const before = { entryFiles: entryFiles(), files: flowFiles() };
    const result = run();
    expect(result.stats.flowReach.recomputed).toBe(false);
    expect(entryFiles()).toEqual(before.entryFiles);
    expect(flowFiles()).toEqual(before.files);
    h.firstCommit = { sha: h.head, entryFiles: before.entryFiles, files: before.files };
  });

  it('recomputes when the user entry points change', () => {
    const result = run(['src/fmt.js#fmt']);
    expect(result.stats.flowReach.recomputed).toBe(true);
    expect(entryFiles().some((r) => r.entry_id.startsWith('user:src/fmt.js'))).toBe(true);
    // And back: recomputed again, the original rows.
    expect(run().stats.flowReach.recomputed).toBe(true);
    expect(entryFiles()).toEqual(h.firstCommit.entryFiles);
  });

  it('reuses the rows of an earlier commit with the same inputs', async () => {
    fs.writeFileSync(path.join(h.dir, 'README.md'), '# fx\n\nMore.\n');
    await h.git.raw(['add', '-f', '--', '.']);
    await h.git.commit('docs only');
    h.head = (await h.git.revparse(['HEAD'])).trim();
    const result = run();
    expect(result.stats.flowReach).toMatchObject({ recomputed: false, reusedFrom: h.firstCommit.sha });
    expect(entryFiles()).toEqual(h.firstCommit.entryFiles);
    expect(flowFiles()).toEqual(h.firstCommit.files);
  });

  it('recomputes when the call graph changes', async () => {
    fs.writeFileSync(path.join(h.dir, 'src/users.js'), lines("import { query } from './db.js';", 'export function listUsers(req, res) {', '  res.json([]);', '}'));
    await h.git.raw(['add', '-f', '--', '.']);
    await h.git.commit('no query');
    h.head = (await h.git.revparse(['HEAD'])).trim();
    expect(run().stats.flowReach.recomputed).toBe(true);
  });
});
