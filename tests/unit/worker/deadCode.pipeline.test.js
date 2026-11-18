// Extract files → Transform → metric_dead_code (CQUAL-003, FR-044) on a small
// fixture git repo parsed with the real JavaScript and Python grammars, so the
// findings come from real raw_symbol and raw_import rows: an `export *`
// barrel named by package.json main, a dynamic import, a Python package with a
// private helper, orphans, and a test file.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const FILES = {
  'package.json': JSON.stringify({ name: 'fixture', private: true, main: 'src/index.js' }),
  'src/index.js': "export { a } from './a.js';\nexport * from './star.js';\n",
  'src/a.js': 'export function a() {\n  return helper();\n}\nexport function unusedA() {}\nfunction helper() {\n  return 1;\n}\nfunction dead() {}\n',
  'src/star.js': 'export const s1 = 1;\nexport function s2() {}\n',
  'src/lazy.js': 'export function load() {}\n',
  'src/app.js': "import { a } from './a.js';\nconst lazy = () => import('./lazy.js');\nexport function run() {\n  return a() + lazy();\n}\n",
  'src/orphan.js': 'export const o = 1;\n',
  'tests/a.test.js': "import { a } from '../src/a.js';\na();\n",
  'py/pkg/__init__.py': 'from .one import f\n',
  'py/pkg/one.py': 'def f():\n    return _h()\n\n\ndef _h():\n    return 1\n\n\ndef _dead():\n    pass\n\n\ndef g():\n    pass\n',
  'py/pkg/two.py': 'from . import one\n\n\ndef run():\n    return one.f()\n',
};

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-deadcode-'));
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
  return { dir, headSha: (await git.revparse(['HEAD'])).trim() };
}

describe('metric_dead_code through Extract files and Transform', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;
  let result;

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'python'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    result = runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  });
  afterAll(() => {
    if (db?.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  const findings = () =>
    db
      .prepare(
        `SELECT d.path, d.reason, s.name, d.possible_dynamic_use AS flag
         FROM metric_dead_code d LEFT JOIN raw_symbol s ON s.id = d.symbol_id
         WHERE d.commit_sha = ? ORDER BY d.path, d.reason, s.name`,
      )
      .all(fixture.headSha)
      .map((r) => [r.path, r.reason, r.name, r.flag]);

  it('runs both stages to done', () => {
    expect(result.status).toBe('done');
  });

  it('records the expected findings per reason with the dynamic-use flag from real symbols and imports', () => {
    expect(findings()).toEqual([
      ['py/pkg/one.py', 'unreferenced_export', 'g', 1],
      ['py/pkg/one.py', 'unused_private', '_dead', 0],
      ['py/pkg/two.py', 'unimported_file', null, 0],
      ['py/pkg/two.py', 'unreferenced_export', 'run', 0],
      ['src/a.js', 'unreferenced_export', 'unusedA', 0],
      ['src/a.js', 'unused_private', 'dead', 0],
      ['src/app.js', 'unimported_file', null, 0],
      ['src/app.js', 'unreferenced_export', 'run', 0],
      ['src/lazy.js', 'unreferenced_export', 'load', 1],
      ['src/orphan.js', 'unimported_file', null, 0],
      ['src/orphan.js', 'unreferenced_export', 'o', 0],
      ['src/star.js', 'unreferenced_export', 's1', 1],
      ['src/star.js', 'unreferenced_export', 's2', 1],
    ]);
  });

  it('leaves the package.json entry, the package __init__ and the test file without whole-file findings', () => {
    const unimported = findings().filter((f) => f[1] === 'unimported_file').map((f) => f[0]);
    expect(unimported).toEqual(['py/pkg/two.py', 'src/app.js', 'src/orphan.js']);
  });
});
