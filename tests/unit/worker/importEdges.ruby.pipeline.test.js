// Ruby imports end to end (RUBY-003, FR-180): the plain gem fixture
// (tests/fixtures/ruby/plain_gem) committed to a git repo, run through
// Extract files and Transform. raw_import holds the literal requires,
// metric_import_edge the resolved file edges (gems stay external), and the
// Architecture module graph, its cycles and the Files dependency tab show the
// Ruby module edges.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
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
import { getModuleGraph, getFileDependencies } from '../../../src/main/queries/moduleQueries.js';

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

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-ruby-imports-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(fixtureFiles())) {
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

describe('Schema.ddl raw_import.kind', () => {
  it('lists require_relative and load next to require', () => {
    const ddl = fs.readFileSync(DDL, 'utf8');
    const table = /CREATE TABLE raw_import \(([\s\S]*?)\n\);/.exec(ddl)?.[1] ?? '';
    const kindLine = table.split('\n').find((l) => /^\s*kind\s/.test(l)) ?? '';
    for (const k of ['require', 'require_relative', 'load']) expect(kindLine).toMatch(new RegExp(`--.*\\b${k}\\b`));
  });
});

describe('Ruby imports on the plain gem fixture', () => {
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
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  // File loads only; the constant rows (RAILS-001) have their own test below.
  const importsOf = (p, constants = false) =>
    db
      .prepare(`SELECT specifier, kind, imported_names, line FROM raw_import WHERE blob_sha = ? AND (kind = 'constant') = ? ORDER BY line, id`)
      .all(fixture.blobs.get(p), constants ? 1 : 0)
      .map((r) => [r.specifier, r.kind, r.imported_names, r.line]);
  const edges = () =>
    db
      .prepare('SELECT from_path, to_path, import_count FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path')
      .all(fixture.headSha)
      .map((r) => [r.from_path, r.to_path, r.import_count]);

  it('Extract files writes raw_import rows with kinds require_relative, require and load', () => {
    expect(run().status).toBe('done');
    expect(importsOf('lib/acme_billing.rb')).toEqual([
      ['json', 'require', null, 3],
      ['acme_billing/version', 'require_relative', null, 4],
      ['acme_billing/invoice', 'require', null, 5],
      ['acme_billing/schema', 'require', null, 6],
    ]);
    expect(importsOf('lib/acme_billing/cli.rb')).toEqual([
      ['optparse', 'require', null, 3],
      ['acme_billing', 'require', null, 4],
      ['acme_billing/defaults.rb', 'load', null, 5],
      ['acme_billing/plugins', 'require', null, 8],
    ]);
    expect(importsOf('Rakefile')).toEqual([
      ['bundler/gem_tasks', 'require', null, 3],
      ['rspec/core/rake_task', 'require', null, 4],
    ]);
  });

  it('Extract files writes constant references as kind constant with the JSON nesting (RAILS-001)', () => {
    expect(run().status).toBe('done');
    expect(importsOf('lib/acme_billing/cli.rb', true)).toEqual([
      ['LoadError', 'constant', '[]', 9],
      ['OptionParser', 'constant', '["AcmeBilling::CLI","AcmeBilling"]', 17],
      ['Invoice', 'constant', '["AcmeBilling::CLI","AcmeBilling"]', 18],
    ]);
  });

  it('Transform writes the file edges; gem requires produce none', () => {
    expect(run().status).toBe('done');
    expect(edges()).toEqual([
      ['bin/acme_billing', 'lib/acme_billing/cli.rb', 1], // the gem's executable (RUBY-007)
      ['lib/acme_billing.rb', 'generated/acme_billing/schema.rb', 1],
      ['lib/acme_billing.rb', 'lib/acme_billing/invoice.rb', 1],
      ['lib/acme_billing.rb', 'lib/acme_billing/version.rb', 1],
      ['lib/acme_billing/cli.rb', 'lib/acme_billing.rb', 1],
      ['lib/acme_billing/cli.rb', 'lib/acme_billing/defaults.rb', 1],
      ['lib/acme_billing/invoice.rb', 'lib/acme_billing/line_item.rb', 1],
      ['lib/acme_billing/line_item.rb', 'lib/acme_billing/invoice.rb', 1],
      ['spec/acme_billing/invoice_spec.rb', 'spec/spec_helper.rb', 1],
      ['spec/spec_helper.rb', 'lib/acme_billing.rb', 1],
    ]);
  });

  it('Architecture shows the Ruby module edges, with the lib ↔ lib/acme_billing cycle', () => {
    expect(run().status).toBe('done');
    // The spec edges are test-only (epic 48 FR-235), listed with includeTestOnly (FR-237).
    const graph = getModuleGraph(db, fixture.headSha, { includeTestOnly: true });
    const pairs = graph.edges.map((e) => [e.from, e.to, e.inCycle, e.testOnly]);
    expect(pairs).toEqual(
      expect.arrayContaining([
        ['bin', 'lib/acme_billing', false, false],
        ['lib', 'generated/acme_billing', false, false],
        ['lib', 'lib/acme_billing', true, false],
        ['lib/acme_billing', 'lib', true, false],
        ['spec', 'lib', false, true],
        ['spec/acme_billing', 'spec', false, true],
      ]),
    );
    expect(pairs).toHaveLength(6);
    expect(getModuleGraph(db, fixture.headSha).edges).toHaveLength(4);
    expect(graph.cycles).toEqual([{ cycleId: expect.any(Number), moduleCount: 2, edgeCount: 2 }]);
    const cycleOf = new Map(graph.modules.map((m) => [m.path, m.cycleId]));
    expect(cycleOf.get('lib')).toBe(graph.cycles[0].cycleId);
    expect(cycleOf.get('lib/acme_billing')).toBe(graph.cycles[0].cycleId);
    expect(cycleOf.get('spec')).toBeNull();
  });

  it('dead code: no unreferenced_export for Ruby, and Gemfile / Rakefile are not unimported files', () => {
    expect(run().status).toBe('done');
    const findings = db
      .prepare('SELECT path, reason FROM metric_dead_code WHERE commit_sha = ? ORDER BY path, reason')
      .all(fixture.headSha)
      .map((r) => [r.path, r.reason]);
    expect(findings).toEqual([]);
  });

  it('the Files dependency tab lists a Ruby file’s imports and importers', () => {
    expect(run().status).toBe('done');
    const deps = getFileDependencies(db, fixture.headSha, 'lib/acme_billing.rb');
    expect(deps.modulePath).toBe('lib');
    expect(deps.inCycle).toBe(true);
    expect(deps.imports.map((d) => [d.path, d.modulePath, d.importCount])).toEqual([
      ['generated/acme_billing/schema.rb', 'generated/acme_billing', 1],
      ['lib/acme_billing/invoice.rb', 'lib/acme_billing', 1],
      ['lib/acme_billing/version.rb', 'lib/acme_billing', 1],
    ]);
    expect(deps.importers.map((d) => [d.path, d.modulePath])).toEqual([
      ['lib/acme_billing/cli.rb', 'lib/acme_billing'],
      ['spec/spec_helper.rb', 'spec'],
    ]);
  });
});
