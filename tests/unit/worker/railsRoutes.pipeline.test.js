// Rails routes end to end (RAILS-003, epic 31 §3 Routes and §7): the
// rails_app fixture (tests/fixtures/ruby/rails_app) committed to a git repo
// and run through Extract files and Transform. Extract files detects the
// commit's Rails app roots and parses their config/routes.rb into raw_route
// (framework rails, handler_text controller#action, handler_symbol_id NULL)
// and raw_route_skip (dynamic routes). Transform writes the per-commit Rails
// detection record, metric_rails_app.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAILS_APP = path.resolve(HERE, '../../fixtures/ruby/rails_app');
const DDL = fs.readFileSync(path.resolve(HERE, '../../../docs/Data Model/Schema.ddl'), 'utf8');

function fixtureFiles(prefix = '') {
  const files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else files[prefix + path.relative(RAILS_APP, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(RAILS_APP);
  return files;
}

async function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-rails-routes-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  const headSha = (await git.revparse(['HEAD'])).trim();
  return { dir, headSha };
}

/** Routes the static parser reads from the fixture: the 67 rows of rails_routes.txt less its 3 dynamic ones (RAILS-004). */
const FIXTURE_ROUTES = 64;

const ROUTES_ONLY = 'Rails.application.routes.draw do\n  get "about", to: "pages#about"\nend\n';

describe('Rails routes through Extract files and Transform', () => {
  let grammars;
  const repos = {};
  let userDataPath;
  let db;

  beforeAll(async () => {
    grammars = await loadGrammars({ languages: ['ruby'] });
    repos.app = await makeRepo(fixtureFiles());
    // The same app in a monorepo folder, next to a routes.rb that is in no Rails app.
    repos.mono = await makeRepo({ ...fixtureFiles('apps/shop/'), 'tools/config/routes.rb': ROUTES_ONLY });
    // A routes.rb with no Gemfile.lock / config/application.rb: not a Rails app.
    repos.plain = await makeRepo({ 'config/routes.rb': ROUTES_ONLY });
  });
  afterAll(() => {
    for (const r of Object.values(repos)) fs.rmSync(r.dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
  });
  afterEach(() => {
    if (db?.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = (repo) => {
    db = openInsightDb(repo.dir, { userDataPath });
    return runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
    });
  };
  const routesAt = (repo, file) =>
    db
      .prepare(
        `SELECT r.framework, r.method, r.path, r.handler_symbol_id, r.handler_text, r.line FROM raw_route r
         JOIN raw_tree_entry t ON t.blob_sha = r.blob_sha
         WHERE t.commit_sha = ? AND t.path = ? ORDER BY r.line, r.id`,
      )
      .all(repo.headSha, file);
  const skipsAt = (repo, file) =>
    db
      .prepare(
        `SELECT s.framework, s.reason, s.line FROM raw_route_skip s
         JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha
         WHERE t.commit_sha = ? AND t.path = ? ORDER BY s.line, s.id`,
      )
      .all(repo.headSha, file);
  const railsApps = (repo) => db.prepare('SELECT * FROM metric_rails_app WHERE commit_sha = ? ORDER BY app_root').all(repo.headSha);

  it('writes raw_route rows with framework rails, controller#action handler text and a NULL handler symbol', () => {
    expect(run(repos.app).status).toBe('done');
    const routes = routesAt(repos.app, 'config/routes.rb');
    expect(routes.length).toBe(FIXTURE_ROUTES);
    for (const r of routes) {
      expect(r.framework).toBe('rails');
      expect(r.handler_symbol_id).toBeNull();
    }
    expect(routes).toContainEqual({
      framework: 'rails',
      method: 'GET',
      path: '/admin/stats',
      handler_symbol_id: null,
      handler_text: 'admin/dashboard#stats',
      line: 41,
    });
    expect(routes.map((r) => `${r.method} ${r.path} ${r.handler_text}`)).toEqual(
      expect.arrayContaining(['GET / home#index', 'GET /admin admin/dashboard#index', 'POST /search search#index']),
    );
  });

  it('writes the skipped dynamic routes to raw_route_skip', () => {
    expect(run(repos.app).status).toBe('done');
    expect(skipsAt(repos.app, 'config/routes.rb').map((s) => [s.framework, s.reason])).toEqual([
      ['rails', 'loop'],
      ['rails', 'variable'],
      ['rails', 'conditional'],
    ]);
  });

  it('writes the per-commit Rails detection record to metric_rails_app', () => {
    expect(run(repos.app).status).toBe('done');
    const routeCount = routesAt(repos.app, 'config/routes.rb').length;
    const [app, ...more] = railsApps(repos.app);
    expect(more).toEqual([]);
    expect(app).toMatchObject({
      commit_sha: repos.app.headSha,
      app_root: '',
      detected_via: JSON.stringify(['gemfile_lock', 'application_rb']),
      route_count: routeCount,
      skipped_route_count: 3,
    });
    expect(app.resolved_constant_count).toBeGreaterThan(0);
    expect(app.unresolved_constant_count).toBeGreaterThan(0);
  });

  it('writes the routes of draw(:name) files as rows of the routes.rb blob, at the draw line (RAILS-004)', () => {
    expect(run(repos.app).status).toBe('done');
    const drawLine = fs
      .readFileSync(path.join(RAILS_APP, 'config/routes.rb'), 'utf8')
      .split('\n')
      .findIndex((l) => l.trim() === 'draw :billing') + 1;
    const drawn = routesAt(repos.app, 'config/routes.rb').filter((r) => r.line === drawLine);
    expect(drawn.map((r) => `${r.method} ${r.path} ${r.handler_text}`)).toEqual([
      'GET /billing billing#show',
      'GET /invoices invoices#index',
      'GET /invoices/:id invoices#show',
    ]);
    expect(routesAt(repos.app, 'config/routes/billing.rb')).toEqual([]);
  });

  it('parses an unchanged routes.rb again when a draw file changed (RAILS-004)', async () => {
    const repo = await makeRepo(fixtureFiles());
    try {
      expect(run(repo).status).toBe('done');
      db.close();
      fs.writeFileSync(path.join(repo.dir, 'config/routes/billing.rb'), 'get "billing", to: "billing#show"\n');
      const git = simpleGit(repo.dir);
      await git.add(['config/routes/billing.rb']);
      await git.commit('fewer billing routes');
      repo.headSha = (await git.revparse(['HEAD'])).trim();
      expect(run(repo).status).toBe('done');
      const routes = routesAt(repo, 'config/routes.rb').map((r) => `${r.method} ${r.path}`);
      expect(routes).toContain('GET /billing');
      expect(routes).not.toContain('GET /invoices');
      expect(routes).toHaveLength(FIXTURE_ROUTES - 2);
    } finally {
      if (db?.open) db.close();
      fs.rmSync(repo.dir, { recursive: true, force: true });
    }
  });

  it('parses routes only inside detected Rails app roots', () => {
    expect(run(repos.mono).status).toBe('done');
    expect(routesAt(repos.mono, 'apps/shop/config/routes.rb').length).toBe(FIXTURE_ROUTES);
    expect(routesAt(repos.mono, 'tools/config/routes.rb')).toEqual([]);
    expect(railsApps(repos.mono).map((a) => [a.app_root, a.skipped_route_count])).toEqual([['apps/shop', 3]]);
    db.close();

    expect(run(repos.plain).status).toBe('done');
    expect(routesAt(repos.plain, 'config/routes.rb')).toEqual([]);
    expect(railsApps(repos.plain)).toEqual([]);
  });
});

describe('Schema.ddl for Rails routes', () => {
  let mem;
  beforeAll(() => {
    mem = new Database(':memory:');
    mem.exec(DDL);
  });
  afterAll(() => mem.close());

  it('documents rails as a raw_route framework', () => {
    expect(DDL).toMatch(/framework\s+TEXT NOT NULL,\s+-- [^\n]*\| axum \| rails\b/);
  });

  it('has raw_route_skip on raw_blob and metric_rails_app keyed by commit and app root', () => {
    expect(mem.prepare('PRAGMA table_info(raw_route_skip)').all().map((c) => c.name)).toEqual([
      'id',
      'blob_sha',
      'framework',
      'reason',
      'line',
      'text',
    ]);
    expect(mem.prepare('PRAGMA foreign_key_list(raw_route_skip)').all().map((f) => f.table)).toEqual(['raw_blob']);
    const cols = mem.prepare('PRAGMA table_info(metric_rails_app)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'commit_sha',
      'app_root',
      'detected_via',
      'route_count',
      'skipped_route_count',
      'resolved_constant_count',
      'unresolved_constant_count',
    ]);
    expect(cols.filter((c) => c.pk > 0).map((c) => c.name)).toEqual(['commit_sha', 'app_root']);
    expect(mem.prepare('PRAGMA foreign_key_list(metric_rails_app)').all().map((f) => f.table)).toEqual(['raw_snapshot']);
  });

  it('migrates a version-30 database in place by adding both tables', () => {
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-rails-migrate-'));
    const dataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    try {
      const old = openInsightDb(repoPath, { userDataPath: dataPath });
      old.exec('DROP TABLE raw_route_skip; DROP TABLE metric_rails_app');
      old.prepare("UPDATE schema_meta SET value = '30' WHERE key = 'schema_version'").run();
      old.close();
      const db2 = openInsightDb(repoPath, { userDataPath: dataPath });
      try {
        const names = db2.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").pluck().all();
        expect(names).toEqual(expect.arrayContaining(['raw_route_skip', 'metric_rails_app']));
        expect(db2.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe(String(SCHEMA_VERSION));
      } finally {
        db2.close();
      }
    } finally {
      fs.rmSync(repoPath, { recursive: true, force: true });
      fs.rmSync(dataPath, { recursive: true, force: true });
    }
  });

  it('bumps the schema and extractor versions', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(31);
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(22);
  });
});
