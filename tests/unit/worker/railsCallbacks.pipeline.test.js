// Rails callbacks and lifecycle edges end to end (RAILS-006, epic 31 FR-186):
// the rails_app fixture (tests/fixtures/ruby/rails_app) through Extract files
// and Transform. Controller callbacks (ApplicationController's
// `before_action :authenticate_user!`, from the included Authentication
// concern, and `before_action :set_locale`; UsersController's
// `before_action :load_user, only: [...]`; Admin::BaseController's
// `before_action :require_admin`; API::V1::UsersController's
// `skip_before_action :authenticate_user!`) become weak `callback` edges in
// metric_call_edge, model callbacks and validations weak `lifecycle` edges
// from the model's class symbol. Flow reach walks through them, and the call
// graph tooltip names the callback.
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
import { computeFlowReach } from '../../../src/worker/transform/flowReach.js';
import { getDiagram } from '../../../src/main/diagrams/diagramQueries.js';
import { buildGraphView } from '../../../src/renderer/lib/graphDiagramModel.js';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-rails-callbacks-'));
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

describe('Rails callback and lifecycle edges through Extract files and Transform', () => {
  let grammars;
  const repos = {};
  const dbs = [];
  const userData = [];

  beforeAll(async () => {
    grammars = await loadGrammars({ languages: ['ruby'] });
    const all = fixtureFiles();
    repos.app = await makeRepo(all);
    // The same code with no Gemfile.lock and no config/application.rb: not a Rails app.
    const plain = { ...all };
    delete plain['Gemfile.lock'];
    delete plain['config/application.rb'];
    repos.plain = await makeRepo(plain);
    for (const repo of Object.values(repos)) {
      const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
      userData.push(userDataPath);
      const db = openInsightDb(repo.dir, { userDataPath });
      dbs.push(db);
      repo.db = db;
      repo.result = await runPipeline({
        db,
        stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
        post: () => {},
        startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
      });
    }
  }, 120_000);
  afterAll(() => {
    for (const db of dbs) if (db.open) db.close();
    for (const r of Object.values(repos)) fs.rmSync(r.dir, { recursive: true, force: true });
    for (const u of userData) fs.rmSync(u, { recursive: true, force: true });
  });

  const edges = (repo, resolution) =>
    repo.db
      .prepare(
        `SELECT f.qualified_name AS fromName, t.qualified_name AS toName, e.resolution, e.via, e.from_path AS fromPath, e.to_path AS toPath
           FROM metric_call_edge e
           JOIN raw_symbol f ON f.id = e.from_symbol_id
           JOIN raw_symbol t ON t.id = e.to_symbol_id
          WHERE e.commit_sha = ? AND e.resolution = ?
          ORDER BY fromName, toName`,
      )
      .all(repo.headSha, resolution);
  const calleesOf = (repo, from) => edges(repo, 'callback').filter((e) => e.fromName === from).map((e) => e.toName);
  const symbolId = (repo, file, qn) =>
    repo.db
      .prepare('SELECT s.id FROM raw_symbol s JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha WHERE t.commit_sha = ? AND t.path = ? AND s.qualified_name = ?')
      .pluck()
      .get(repo.headSha, file, qn);

  it('runs both repos', () => {
    expect(repos.app.result.status).toBe('done');
    expect(repos.plain.result.status).toBe('done');
  });

  it('adds before_action edges from actions, inherited from ApplicationController, with only: honoured', () => {
    expect(calleesOf(repos.app, 'UsersController#show')).toEqual(['ApplicationController#set_locale', 'Authentication#authenticate_user!', 'UsersController#load_user']);
    expect(calleesOf(repos.app, 'UsersController#index')).toEqual(['ApplicationController#set_locale', 'Authentication#authenticate_user!']);
    expect(calleesOf(repos.app, 'Admin::UsersController#show')).toEqual([
      'Admin::BaseController#require_admin',
      'ApplicationController#set_locale',
      'Authentication#authenticate_user!',
    ]);
    const auth = edges(repos.app, 'callback').find((e) => e.fromName === 'UsersController#show' && e.toName === 'Authentication#authenticate_user!');
    expect(auth).toMatchObject({ via: 'before_action :authenticate_user!', fromPath: 'app/controllers/users_controller.rb', toPath: 'app/controllers/concerns/authentication.rb' });
  });

  it('honours skip_before_action', () => {
    expect(calleesOf(repos.app, 'API::V1::UsersController#show')).toEqual(['ApplicationController#set_locale']);
  });

  it('adds lifecycle edges from each model to its callback and validation methods', () => {
    const life = edges(repos.app, 'lifecycle').map((e) => `${e.fromName} -> ${e.toName} (${e.via})`);
    expect(life).toEqual([
      'Post -> Post#strip_title (before_validation :strip_title)',
      'User -> Trackable#track_creation (after_create :track_creation)',
      'User -> User#email_domain_allowed (validate :email_domain_allowed)',
      'User -> User#normalize_email (before_save :normalize_email)',
      'User -> User#sync_to_crm (after_commit :sync_to_crm)',
    ]);
  });

  it('lets flow reach pass through callback edges: UsersController#show reaches the authentication callback', () => {
    const show = symbolId(repos.app, 'app/controllers/users_controller.rb', 'UsersController#show');
    const callEdges = repos.app.db
      .prepare('SELECT from_symbol_id AS fromSymbolId, to_symbol_id AS toSymbolId, from_path AS fromPath, to_path AS toPath, resolution FROM metric_call_edge WHERE commit_sha = ?')
      .all(repos.app.headSha);
    const flow = computeFlowReach({
      entries: [{ entryId: 'http_route:config/routes.rb GET /users/:id', kind: 'http_route', path: 'app/controllers/users_controller.rb', symbolId: show }],
      callEdges,
    });
    const reached = flow.entryFiles.map((f) => f.path);
    expect(reached).toContain('app/controllers/concerns/authentication.rb');
    expect(reached).toContain('app/controllers/application_controller.rb');
    expect(flow.entryFiles.find((f) => f.path === 'app/controllers/concerns/authentication.rb').level).toBe('call');
  });

  it('never reports callback and validation methods as likely dead code', () => {
    const likely = repos.app.db
      .prepare(
        `SELECT s.qualified_name FROM metric_dead_code d JOIN raw_symbol s ON s.id = d.symbol_id
          WHERE d.commit_sha = ? AND d.possible_dynamic_use = 0`,
      )
      .pluck()
      .all(repos.app.headSha);
    for (const m of ['UsersController#load_user', 'ApplicationController#set_locale', 'Admin::BaseController#require_admin', 'User#normalize_email', 'User#email_domain_allowed', 'User#sync_to_crm', 'Post#strip_title']) {
      expect(likely).not.toContain(m);
    }
  });

  it('names the callback in the call graph tooltip, in the weak-edge style', () => {
    const model = getDiagram(repos.app.db, repos.app.headSha, 'call_graph', { kind: 'function', path: 'app/controllers/users_controller.rb', name: 'UsersController#show' }, {});
    const e = model.edges.find((x) => x.attrs?.via === 'before_action :load_user');
    expect(e).toBeTruthy();
    expect(e.attrs).toMatchObject({ resolution: 'callback', style: 'dotted' });
    const layout = { kind: 'graph', width: 0, height: 0, nodes: {}, edges: {} };
    model.nodes.forEach((n, i) => { layout.nodes[n.id] = { x: i * 200, y: 0, width: 160, height: 36 }; });
    for (const x of model.edges) layout.edges[x.id] = { points: [{ x: layout.nodes[x.from].x, y: 18 }, { x: layout.nodes[x.to].x, y: 18 }] };
    const v = buildGraphView(model, layout);
    expect(v.edges.find((x) => x.id === e.id).title).toMatch(/^before_action :load_user/);
  });

  it('shows a model’s lifecycle node as <lifecycle> in the call graph', () => {
    const model = getDiagram(repos.app.db,repos.app.headSha, 'call_graph', { kind: 'function', path: 'app/models/user.rb', name: 'User#normalize_email' }, {});
    expect(model.nodes.map((n) => n.label)).toContain('User <lifecycle>');
  });

  it('adds no callback or lifecycle edges outside a detected Rails app', () => {
    expect(edges(repos.plain, 'callback')).toEqual([]);
    expect(edges(repos.plain, 'lifecycle')).toEqual([]);
  });
});
