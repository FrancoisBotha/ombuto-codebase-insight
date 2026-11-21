// Extract files → raw_import and Transform → metric_import_edge (MODST-001,
// FR-034/FR-035) on a small fixture git repo with TS/JS/TSX and Python files,
// a deliberate two-file cycle in each ecosystem, an external import and an
// unresolved relative one. Re-running both stages yields identical rows.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { parseImportStats } from '../../../src/worker/transform/importEdges.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const FILES = {
  'package.json': JSON.stringify({ name: 'fixture', private: true }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['src/lib/*'] } } }),
  'src/a.ts': "import { b } from './b';\nimport type { T } from '@lib/types';\nimport React from 'react';\nexport const a = () => b();\n",
  'src/b.ts': "import { a } from './a';\nexport const b = () => a();\nexport const lazy = () => import('./c');\n",
  'src/c.js': "const util = require('./lib/util');\nmodule.exports = util;\n",
  'src/lib/types.ts': 'export type T = number;\n',
  'src/lib/util.js': "export * from './missing';\n",
  'src/App.jsx': "import { a } from './a';\nexport const App = () => <div>{a()}</div>;\n",
  'src/View.tsx': "import { App } from './App';\nexport const View = () => <App />;\n",
  'py/pkg/__init__.py': '',
  'py/pkg/one.py': 'from . import two\n\ndef f():\n    return two.g()\n',
  'py/pkg/two.py': 'import os\nfrom pkg.one import f\n\ndef g():\n    return f()\n',
};

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-imports-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  const headSha = (await git.revparse(['HEAD'])).trim();
  const lsTree = await git.raw(['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = new Map();
  for (const rec of lsTree.split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return { dir, headSha, blobs };
}

describe('raw_import and metric_import_edge through Extract files and Transform', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;
  let events;

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    events = [];
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: (e) => events.push(e),
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  const importsOf = (p) =>
    db
      .prepare('SELECT specifier, kind, imported_names, line FROM raw_import WHERE blob_sha = ? ORDER BY line, id')
      .all(fixture.blobs.get(p));
  const edges = () =>
    db
      .prepare('SELECT from_path, to_path, import_count FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path')
      .all(fixture.headSha)
      .map((r) => [r.from_path, r.to_path, r.import_count]);

  it('Extract files writes raw_import rows for JS, JSX, TS, TSX and Python blobs', () => {
    expect(run().status).toBe('done');
    expect(importsOf('src/a.ts')).toEqual([
      { specifier: './b', kind: 'static', imported_names: '["b"]', line: 1 },
      { specifier: '@lib/types', kind: 'type_only', imported_names: '["T"]', line: 2 },
      { specifier: 'react', kind: 'static', imported_names: '["default"]', line: 3 },
    ]);
    expect(importsOf('src/b.ts')).toEqual([
      { specifier: './a', kind: 'static', imported_names: '["a"]', line: 1 },
      { specifier: './c', kind: 'dynamic', imported_names: null, line: 3 },
    ]);
    expect(importsOf('src/c.js')).toEqual([{ specifier: './lib/util', kind: 'require', imported_names: null, line: 1 }]);
    expect(importsOf('src/App.jsx')).toEqual([{ specifier: './a', kind: 'static', imported_names: '["a"]', line: 1 }]);
    expect(importsOf('src/View.tsx')).toEqual([{ specifier: './App', kind: 'static', imported_names: '["App"]', line: 1 }]);
    expect(importsOf('py/pkg/one.py')).toEqual([{ specifier: '.', kind: 'static', imported_names: '["two"]', line: 1 }]);
    expect(importsOf('py/pkg/two.py')).toEqual([
      { specifier: 'os', kind: 'static', imported_names: null, line: 1 },
      { specifier: 'pkg.one', kind: 'static', imported_names: '["f"]', line: 2 },
    ]);
  });

  it('Transform writes the exact resolved edges for HEAD, including both two-file cycles, and drops externals', () => {
    expect(run().status).toBe('done');
    expect(edges()).toEqual([
      ['py/pkg/one.py', 'py/pkg/two.py', 1],
      ['py/pkg/two.py', 'py/pkg/one.py', 1],
      ['src/App.jsx', 'src/a.ts', 1],
      ['src/View.tsx', 'src/App.jsx', 1],
      ['src/a.ts', 'src/b.ts', 1],
      ['src/a.ts', 'src/lib/types.ts', 1],
      ['src/b.ts', 'src/a.ts', 1],
      ['src/b.ts', 'src/c.js', 1],
      ['src/c.js', 'src/lib/util.js', 1],
    ]);
  });

  it('records resolved vs unresolved in-repo import counts in the transform stage stats', () => {
    const result = run();
    expect(result.status).toBe('done');
    const stage = db.prepare("SELECT status, error FROM pipeline_stage WHERE run_id = ? AND stage = 'transform'").get(result.runId);
    expect(stage.status).toBe('done');
    // 9 resolved imports; `export * from './missing'` is the one unresolved relative import.
    expect(parseImportStats(stage.error)).toEqual({ resolved: 9, unresolved: 1 });
    const completed = events.find((e) => e.type === WORKER_MSG.STAGE_COMPLETED && e.stage === 'transform');
    // stats.calls (CALLG-003) is there too: the fixture's functions make calls;
    // and stats.entryPoints (FLOW-002): its exported functions are public API;
    // and stats.flowReach (FLOW-003): those entry points are walked.
    expect(completed.stats).toEqual({
      imports: { resolved: 9, unresolved: 1 },
      calls: expect.objectContaining({ files: expect.any(Number) }),
      entryPoints: expect.objectContaining({ total: expect.any(Number) }),
      flowReach: expect.objectContaining({ entryPoints: expect.any(Number), ms: expect.any(Number) }),
    });
  });

  it('re-running extract + transform yields identical raw_import and metric_import_edge rows', () => {
    const first = run();
    const snapshot = () => ({
      imports: db
        .prepare('SELECT blob_sha, specifier, kind, imported_names, line FROM raw_import ORDER BY blob_sha, line, specifier')
        .all(),
      edges: db.prepare('SELECT * FROM metric_import_edge ORDER BY commit_sha, from_path, to_path').all(),
    });
    const after1 = snapshot();
    expect(after1.imports.length).toBe(12);
    const second = run();
    expect(snapshot()).toEqual(after1);
    expect(second.stages.map((s) => s.rowsWritten)).toEqual(first.stages.map((s) => s.rowsWritten));
  });
});
