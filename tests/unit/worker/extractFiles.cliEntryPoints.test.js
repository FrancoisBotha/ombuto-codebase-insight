// Extract files writes CLI command entry points (FLOW-006, epic 27 FR-171) to
// raw_entry_point: kind cli_command, the library's rule, the command name as
// label, and the handler symbol (in the same blob) when it resolves.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const FILES = {
  'cmd/serve.go': 'package cmd\n\nimport "github.com/spf13/cobra"\n\nvar serveCmd = &cobra.Command{Use: "serve", RunE: runServe}\n\nfunc runServe(c *cobra.Command, a []string) error { return nil }\n',
  'tool/cli.py': 'import click\n\n@click.command()\ndef sync_all():\n    pass\n',
  'src/cli.js': "const { program } = require('commander');\nprogram.command('lint').action(lintAll);\n",
};

describe('extractFiles · raw_entry_point cli_command (FR-171)', () => {
  let dir;
  let headSha;
  const blobs = new Map();
  let userDataPath;
  let db;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-cli-'));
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
    headSha = (await git.revparse(['HEAD'])).trim();
    for (const rec of (await git.raw(['ls-tree', '-r', '-z', 'HEAD'])).split('\0').filter(Boolean)) {
      const [meta, p] = rec.split('\t');
      blobs.set(p, meta.split(' ')[2]);
    }
    const grammars = await loadGrammars({ languages: ['go', 'python', 'javascript'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(dir, { userDataPath });
    await runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
      post: () => {},
      startRun: { repoPath: dir, repoId: repoId(dir), headSha, branch: 'main' },
    });
  });
  afterAll(() => {
    if (db?.open) db.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const entriesOf = (p) =>
    db
      .prepare(
        `SELECT e.kind, e.rule, e.label, s.qualified_name AS handler, s.blob_sha AS handler_blob, e.handler_text, e.line
           FROM raw_entry_point e LEFT JOIN raw_symbol s ON s.id = e.handler_symbol_id
          WHERE e.blob_sha = ? ORDER BY e.id`,
      )
      .all(blobs.get(p));

  it('writes one row per command with its handler symbol when it resolves', () => {
    const go = blobs.get('cmd/serve.go');
    const py = blobs.get('tool/cli.py');
    expect(entriesOf('cmd/serve.go')).toEqual([
      { kind: 'cli_command', rule: 'cobra', label: 'serve', handler: 'runServe', handler_blob: go, handler_text: 'runServe', line: 5 },
    ]);
    expect(entriesOf('tool/cli.py')).toEqual([
      { kind: 'cli_command', rule: 'click', label: 'sync-all', handler: 'sync_all', handler_blob: py, handler_text: 'sync_all', line: 3 },
    ]);
    expect(entriesOf('src/cli.js')).toEqual([
      { kind: 'cli_command', rule: 'commander', label: 'lint', handler: null, handler_blob: null, handler_text: 'lintAll', line: 2 },
    ]);
  });
});
