// Rails route handlers end to end (RAILS-005, epic 31 §3 "Route handler
// resolution", FR-185): the rails_app fixture (tests/fixtures/ruby/rails_app)
// through Extract files and Transform. Each rails raw_route resolves to its
// controller action (Zeitwerk naming), and becomes an http_route row in
// metric_entry_point on the handler's path and symbol; request flow diagrams
// (epic 19) start from those routes, and flow reach (epic 27) counts them.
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
import { getDiagram } from '../../../src/main/diagrams/diagramQueries.js';
import { listCallDiagrams } from '../../../src/main/diagrams/callDiagrams.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAILS_APP = path.resolve(HERE, '../../fixtures/ruby/rails_app');

function fixtureFiles() {
  const files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else files[path.relative(RAILS_APP, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(RAILS_APP);
  return files;
}

async function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-rails-handlers-'));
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
  return { dir, headSha: (await git.revparse(['HEAD'])).trim() };
}

describe('Rails route handlers through Extract files and Transform', () => {
  let repo;
  let db;
  let userDataPath;
  let result;

  beforeAll(async () => {
    const grammars = await loadGrammars({ languages: ['ruby'] });
    repo = await makeRepo(fixtureFiles());
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(repo.dir, { userDataPath });
    result = await runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
    });
  }, 120_000);
  afterAll(() => {
    if (db?.open) db.close();
    fs.rmSync(repo.dir, { recursive: true, force: true });
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const routeEntries = () =>
    db
      .prepare(
        `SELECT e.entry_id AS entryId, e.kind, e.rule, e.label, e.path, e.line, e.symbol_id AS symbolId, s.qualified_name AS handler
           FROM metric_entry_point e LEFT JOIN raw_symbol s ON s.id = e.symbol_id
          WHERE e.commit_sha = ? AND e.source = 'raw_route' ORDER BY e.entry_id`,
      )
      .all(repo.headSha);

  it('runs the pipeline without failing on unresolved handlers or mount routes', () => {
    expect(result.status).toBe('done');
  });

  it('writes resolved routes as http_route entry points on the handler path and symbol', () => {
    const byLabel = new Map(routeEntries().map((e) => [e.label, e]));
    expect(byLabel.get('GET /users/:id')).toMatchObject({
      kind: 'http_route',
      rule: 'rails',
      path: 'app/controllers/users_controller.rb',
      handler: 'UsersController#show',
    });
    expect(byLabel.get('GET /admin/users')).toMatchObject({ path: 'app/controllers/admin/users_controller.rb', handler: 'Admin::UsersController#index' });
    expect(byLabel.get('GET /api/v1/me')).toMatchObject({ path: 'app/controllers/api/v1/users_controller.rb', handler: 'API::V1::UsersController#me' });
  });

  it('keeps unresolved handlers and the mount route as routes with no handler symbol', () => {
    const byLabel = new Map(routeEntries().map((e) => [e.label, e]));
    expect(byLabel.get('ALL /reports')).toMatchObject({ kind: 'http_route', path: 'config/routes.rb', symbolId: null });
    // No HealthController in the fixture.
    expect(byLabel.get('GET /health')).toMatchObject({ kind: 'http_route', path: 'config/routes.rb', symbolId: null });
  });

  it('starts request flows from Rails routes, labelled GET /users/:id with handler UsersController#show', () => {
    const { routes } = listCallDiagrams(db, repo.headSha);
    const route = routes.find((r) => r.method === 'GET' && r.path === '/users/:id');
    expect(route).toMatchObject({ framework: 'rails', handler: 'UsersController#show', handlerResolved: true });
    const model = getDiagram(db, repo.headSha, 'request_flow', route.scope, {});
    expect(model.title).toBe('Request flow: GET /users/:id');
    const first = model.messages[0];
    expect(first).toMatchObject({ from: 'client', kind: 'call', label: 'GET /users/:id' });
    expect(model.participants.find((p) => p.id === first.to)).toMatchObject({ kind: 'class', label: 'UsersController' });
    expect(JSON.stringify(model.notes ?? [])).not.toContain('Handler not resolved');
    // The before_action callbacks run as part of the flow.
    expect(model.messages.map((m) => m.label)).toContain('before_action :load_user');
  });

  it('counts routes per file in flow reach: UsersController#show is reached by 1 route and is not dead code', () => {
    const show = routeEntries().filter((e) => e.handler === 'UsersController#show');
    expect(show).toHaveLength(1);
    const flow = db
      .prepare('SELECT reach_prod AS reachProd, by_kind AS byKind FROM metric_flow_file WHERE commit_sha = ? AND path = ?')
      .get(repo.headSha, 'app/controllers/users_controller.rb');
    const userRoutes = routeEntries().filter((e) => e.path === 'app/controllers/users_controller.rb').length;
    expect(userRoutes).toBeGreaterThan(1);
    expect(JSON.parse(flow.byKind).http_route).toBe(userRoutes);
    const reachedShow = db
      .prepare(`SELECT COUNT(*) FROM metric_flow_entry_file f JOIN metric_entry_point e ON e.commit_sha = f.commit_sha AND e.entry_id = f.entry_id
                 WHERE f.commit_sha = ? AND e.kind = 'http_route' AND e.symbol_id = ? AND f.path = ?`)
      .pluck()
      .get(repo.headSha, show[0].symbolId, 'app/controllers/users_controller.rb');
    expect(reachedShow).toBe(1);
    const likelyDead = db
      .prepare('SELECT COUNT(*) FROM metric_dead_code WHERE commit_sha = ? AND symbol_id = ? AND possible_dynamic_use = 0')
      .pluck()
      .get(repo.headSha, show[0].symbolId);
    expect(likelyDead).toBe(0);
  });
});
