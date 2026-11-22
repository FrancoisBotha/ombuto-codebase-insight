// Ruby tests and entry points end to end (RUBY-007, FR-182): the plain gem
// fixture (tests/fixtures/ruby/plain_gem) committed to a git repo, run
// through Extract files and Transform. The bin/ executable (an extensionless
// file with a ruby shebang), the gemspec executable that names it, the Rake
// tasks and the spec's examples are entry points, the spec maps to the file
// it tests, and flow reach starts from the bin/ executable and the Rake tasks.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { isGeneratedPath } from '../../../src/shared/files/fileHeuristics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLAIN_GEM = path.resolve(HERE, '../../fixtures/ruby/plain_gem');
const DDL = path.resolve(HERE, '../../../docs/Data Model/Schema.ddl');

function fixtureFiles() {
  const files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else files[path.relative(PLAIN_GEM, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(PLAIN_GEM);
  return files;
}

describe('Schema.ddl raw_entry_point.rule', () => {
  it('lists ruby_main, ruby_bin, rake_task and thor', () => {
    const ddl = fs.readFileSync(DDL, 'utf8');
    const table = /CREATE TABLE raw_entry_point \(([\s\S]*?)\n\);/.exec(ddl)?.[1] ?? '';
    const ruleLine = table.split('\n').find((l) => /^\s*rule\s/.test(l)) ?? '';
    for (const r of ['ruby_main', 'ruby_bin', 'rake_task', 'thor']) expect(ruleLine).toMatch(new RegExp(`--.*\\b${r}\\b`));
  });
});

describe('Ruby entry points on the plain gem fixture', () => {
  const h = {};

  beforeAll(async () => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-ruby-entry-'));
    const git = simpleGit(h.dir);
    await git.init();
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    await git.addConfig('core.autocrlf', 'false');
    for (const [rel, content] of Object.entries(fixtureFiles())) {
      fs.mkdirSync(path.join(h.dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, rel), content);
    }
    await git.raw(['add', '-f', '--', '.']);
    await git.commit('fixture');
    h.headSha = (await git.revparse(['HEAD'])).trim();
    h.grammars = await loadGrammars({ languages: ['ruby'] });
    h.userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    h.db = openInsightDb(h.dir, { userDataPath: h.userDataPath });
    h.result = runPipeline({
      db: h.db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: h.grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.headSha, branch: 'main' },
    });
  });
  afterAll(() => {
    if (h.db?.open) h.db.close();
    fs.rmSync(h.dir, { recursive: true, force: true });
    fs.rmSync(h.userDataPath, { recursive: true, force: true });
  });

  const entries = () =>
    h.db
      .prepare('SELECT entry_id, kind, rule, label, path FROM metric_entry_point WHERE commit_sha = ? ORDER BY entry_id')
      .all(h.headSha);
  const reachOf = (entryId) =>
    h.db
      .prepare('SELECT path FROM metric_flow_entry_file WHERE commit_sha = ? AND entry_id = ? ORDER BY path')
      .all(h.headSha, entryId)
      .map((r) => r.path);

  it('a script directly in bin/ is source, not build output; deeper bin/ files still are', () => {
    expect(isGeneratedPath('bin/acme_billing')).toBe(false);
    expect(isGeneratedPath('bin/setup.rb')).toBe(false);
    expect(isGeneratedPath('bin/Debug/App.dll')).toBe(true);
    expect(isGeneratedPath('bin/App.dll')).toBe(true);
    expect(isGeneratedPath('vendor/bin/tool')).toBe(true);
  });

  it('runs, and the extensionless bin/ script is parsed as Ruby', () => {
    expect(h.result.status).toBe('done');
    const row = h.db
      .prepare(
        `SELECT b.language, b.parse_status FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha
          WHERE t.commit_sha = ? AND t.path = 'bin/acme_billing'`,
      )
      .get(h.headSha);
    expect(row).toEqual({ language: 'ruby', parse_status: 'parsed' });
  });

  it('the bin/ executable (also named by the gemspec) is one ruby_bin entry point; the Rake tasks are rake_task commands', () => {
    const prod = entries().filter((e) => e.kind !== 'test' && e.kind !== 'public_api');
    expect(prod.map((e) => [e.entry_id, e.kind, e.rule, e.label, e.path])).toEqual([
      ['cli_command:Rakefile#<module> default', 'cli_command', 'rake_task', 'default', 'Rakefile'],
      ['cli_command:Rakefile#<module> invoices:sample', 'cli_command', 'rake_task', 'invoices:sample', 'Rakefile'],
      ['cli_command:Rakefile#<module> spec', 'cli_command', 'rake_task', 'spec', 'Rakefile'],
      ['main:bin/acme_billing#__main__', 'main', 'ruby_bin', 'bin acme_billing', 'bin/acme_billing'],
    ]);
  });

  it('the spec example is a test entry point, and the spec maps to the file it tests', () => {
    const tests = entries().filter((e) => e.kind === 'test');
    expect(tests.map((e) => [e.rule, e.label, e.path])).toEqual(
      expect.arrayContaining([['test_function', 'it "sums its lines"', 'spec/acme_billing/invoice_spec.rb']]),
    );
    const hasTest = (p) => h.db.prepare('SELECT has_test FROM metric_file WHERE commit_sha = ? AND path = ?').get(h.headSha, p).has_test;
    expect(hasTest('lib/acme_billing/invoice.rb')).toBe(1);
    expect(hasTest('lib/acme_billing.rb')).toBe(1); // required by spec_helper
  });

  it('flow reach starts from the bin/ executable and the Rake tasks', () => {
    const bin = reachOf('main:bin/acme_billing#__main__');
    expect(bin).toEqual(expect.arrayContaining(['bin/acme_billing', 'lib/acme_billing/cli.rb']));
    for (const id of ['cli_command:Rakefile#<module> default', 'cli_command:Rakefile#<module> invoices:sample', 'cli_command:Rakefile#<module> spec']) {
      expect(reachOf(id)).toContain('Rakefile');
    }
  });

  it('dead code does not report the bin/ executable as an unimported file', () => {
    const findings = h.db
      .prepare("SELECT path FROM metric_dead_code WHERE commit_sha = ? AND reason = 'unimported_file'")
      .all(h.headSha)
      .map((r) => r.path);
    expect(findings).not.toContain('bin/acme_billing');
  });
});
