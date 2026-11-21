// Extract files writes program-main entry points (FLOW-001, epic 27 FR-167):
// raw_entry_point rows (blob, kind, rule, label, handler symbol or NULL,
// handler text, line) for Go, Rust, Java, C# and Python, and for the files a
// package.json names (rows on the package.json blob). The Python __main__
// block's calls are written to raw_call under its synthetic __main__ symbol.
// Re-running is idempotent and the rows count towards rows_written, also
// when a later run reuses the blobs. EXTRACT_VERSION is bumped (FR-105).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const FILES = {
  'cmd/app/main.go': 'package main\n\nfunc main() {\n\trun()\n}\n\nfunc run() {}\n',
  'lib/util.go': 'package util\n\nfunc main() {}\n',
  'src/main.rs': 'fn main() {\n    start();\n}\n\nfn start() {}\n',
  'src/App.java': 'public class App {\n    public static void main(String[] args) {}\n}\n',
  'web/Program.cs': 'var app = Build();\napp.Run();\n',
  'tool/cli.py': 'def main():\n    pass\n\nif __name__ == "__main__":\n    main()\n',
  'package.json': JSON.stringify({ name: 'demo', main: 'src/index.js', bin: { demo: './bin/demo.js' } }, null, 2),
  'src/index.js': 'console.log("hi");\n',
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-entrypoints-'));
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

describe('extractFiles · raw_entry_point (FR-167)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['go', 'rust', 'java', 'c_sharp', 'python', 'javascript'] });
  });
  afterAll(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(repo.dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
    });
  const entriesOf = (p) =>
    db
      .prepare(
        `SELECT e.kind, e.rule, e.label, s.qualified_name AS handler, s.blob_sha AS handler_blob, e.handler_text, e.line
           FROM raw_entry_point e LEFT JOIN raw_symbol s ON s.id = e.handler_symbol_id
          WHERE e.blob_sha = ? ORDER BY e.id`,
      )
      .all(repo.blobs.get(p));

  it('bumps EXTRACT_VERSION for raw_entry_point (FR-105)', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(12); // 12 = raw_entry_point; later tickets bump it again
  });

  it('writes mains with their handler symbols from the same blob', async () => {
    await run();
    expect(entriesOf('cmd/app/main.go')).toEqual([
      { kind: 'main', rule: 'go_main', label: 'func main', handler: 'main', handler_blob: repo.blobs.get('cmd/app/main.go'), handler_text: 'main', line: 3 },
    ]);
    expect(entriesOf('lib/util.go')).toEqual([]);
    expect(entriesOf('src/main.rs').map((e) => [e.rule, e.handler])).toEqual([['rust_main', 'main']]);
    expect(entriesOf('src/App.java').map((e) => [e.rule, e.handler])).toEqual([['java_main', 'App.main']]);
    expect(entriesOf('web/Program.cs')).toEqual([
      { kind: 'main', rule: 'csharp_top_level', label: 'top-level statements', handler: null, handler_blob: null, handler_text: '<module>', line: 1 },
    ]);
  });

  it('writes the Python __main__ block with its calls under the synthetic __main__ symbol', async () => {
    await run();
    const blob = repo.blobs.get('tool/cli.py');
    expect(entriesOf('tool/cli.py')).toEqual([
      { kind: 'main', rule: 'python_main_block', label: 'if __name__ == "__main__"', handler: '__main__', handler_blob: blob, handler_text: '__main__', line: 4 },
    ]);
    const calls = db
      .prepare(
        `SELECT c.callee_name, c.line FROM raw_call c JOIN raw_symbol s ON s.id = c.caller_symbol_id
          WHERE c.blob_sha = ? AND s.name = '__main__'`,
      )
      .all(blob);
    expect(calls).toEqual([{ callee_name: 'main', line: 5 }]);
  });

  it('writes package.json main and bin entries on the package.json blob', async () => {
    await run();
    expect(entriesOf('package.json').map((e) => [e.rule, e.label, e.handler, e.handler_text])).toEqual([
      ['package_main', 'main', null, 'src/index.js'],
      ['package_bin', 'bin demo', null, 'bin/demo.js'],
    ]);
    expect(entriesOf('src/index.js')).toEqual([]);
  });

  it('is idempotent and counts entry point rows in rows_written, also when the blobs are reused', async () => {
    const first = await run();
    const snapshot = () => db.prepare('SELECT blob_sha, kind, rule, label, handler_text, line FROM raw_entry_point ORDER BY blob_sha, line, rule').all();
    const after1 = snapshot();
    expect(after1).toHaveLength(7);
    const second = await run();
    expect(snapshot()).toEqual(after1);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});
