// Extract files with Ruby (RUBY-002, FR-179, NFR-060): Ruby blobs (.rb,
// Gemfile, Rakefile) are parsed into raw_symbol / raw_function instead of
// staying parse_status = skipped, a Ruby file the grammar cannot parse is
// parse_status = error without failing the run, and a class reopened in two
// files gives one symbol per file that Inventory counts once.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { getInventorySymbols } from '../../../src/main/queries/symbolQueries.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const FILES = {
  'lib/billing/invoice.rb': read('sample.rb'),
  'lib/billing/invoice_ext.rb': read('ruby/invoice_ext.rb'),
  'lib/broken.rb': read('broken.rb'),
  Rakefile: 'task :default do\n  puts "hi"\nend\n\ndef helper(x)\n  x if x\nend\n',
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-ruby-'));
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
  const blobs = new Map();
  for (const rec of (await git.raw(['ls-tree', '-r', '-z', 'HEAD'])).split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return { dir, headSha, blobs };
}

describe('extractFiles · Ruby blobs', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    fixture = await makeRepo();
    grammars = await loadGrammars({ languages: ['ruby'] });
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  const blobRow = (p) => db.prepare('SELECT * FROM raw_blob WHERE blob_sha = ?').get(fixture.blobs.get(p));
  const symbolsOf = (p) => db.prepare('SELECT * FROM raw_symbol WHERE blob_sha = ? ORDER BY start_line, id').all(fixture.blobs.get(p));

  it('parses Ruby blobs instead of skipping them, with symbols and function metrics', () => {
    expect(run().status).toBe('done');
    for (const p of ['lib/billing/invoice.rb', 'lib/billing/invoice_ext.rb', 'Rakefile']) {
      expect(blobRow(p), p).toMatchObject({ language: 'ruby', parse_status: 'parsed', parse_error: null });
    }
    const q = Object.fromEntries(symbolsOf('lib/billing/invoice.rb').map((s) => [s.qualified_name, s]));
    expect(q['Billing::Invoice.build']).toMatchObject({ kind: 'method', is_exported: 1, has_doc: 1 });
    expect(q['Admin::UsersController#index']).toMatchObject({ kind: 'method', visibility: 'public' });
    expect(q['Billing::Invoice#secret']).toMatchObject({ visibility: 'private', is_exported: 0 });
    const sum = db.prepare('SELECT * FROM raw_function WHERE symbol_id = ?').get(q['Billing::Invoice#sum'].id);
    expect(sum).toMatchObject({ decision_points: 5, max_nesting: 1, nesting_weight: 5, cognitive: 6 });
    expect(symbolsOf('Rakefile').map((s) => s.qualified_name)).toEqual(['helper']);
  });

  it('marks a Ruby file the grammar cannot parse as error, writes no symbols for it, and the run completes', () => {
    expect(run().status).toBe('done');
    const broken = blobRow('lib/broken.rb');
    expect(broken).toMatchObject({ language: 'ruby', parse_status: 'error' });
    expect(broken.parse_error).toMatch(/syntax error at line \d+/);
    expect(symbolsOf('lib/broken.rb')).toEqual([]);
  });

  it('gives a reopened class one symbol per file, and Inventory counts it once', () => {
    run();
    const invoices = db
      .prepare("SELECT blob_sha FROM raw_symbol WHERE qualified_name = 'Billing::Invoice' AND kind = 'class'")
      .all()
      .map((r) => r.blob_sha)
      .sort();
    expect(invoices).toEqual([fixture.blobs.get('lib/billing/invoice.rb'), fixture.blobs.get('lib/billing/invoice_ext.rb')].sort());
    const ruby = getInventorySymbols(db, fixture.headSha).languageUnits.find((u) => u.language === 'ruby');
    // Billing::Invoice, #<Class:Billing::Invoice>, Admin::UsersController; module Billing once
    expect(ruby.kinds).toMatchObject({ class: 3, module: 1 });
  });
});
