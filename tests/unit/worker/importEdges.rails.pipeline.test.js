// Rails constant edges end to end (RAILS-002, epic 31 FR-184): the small Rails
// fixture (tests/fixtures/ruby/rails_mini) committed to a git repo, run
// through Extract files and Transform. Constant references resolve through
// Zeitwerk naming (app/* roots with concerns, autoloaded lib, the API acronym)
// into metric_import_edge, so Architecture shows app/controllers →
// app/models → app/services.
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
import { getModuleGraph } from '../../../src/main/queries/moduleQueries.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RAILS_MINI = path.resolve(HERE, '../../fixtures/ruby/rails_mini');

function fixtureFiles() {
  const files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else files[path.relative(RAILS_MINI, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(RAILS_MINI);
  return files;
}

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-rails-imports-'));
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
  return { dir, headSha };
}

describe('Rails constant edges on the rails_mini fixture', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;
  const posted = [];

  beforeAll(async () => {
    fixture = await makeRepo();
    grammars = await loadGrammars({ languages: ['ruby'] });
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    posted.length = 0;
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: (m) => posted.push(m),
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  const edges = () =>
    db
      .prepare('SELECT from_path, to_path, import_count FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path')
      .all(fixture.headSha)
      .map((r) => [r.from_path, r.to_path, r.import_count]);

  it('Transform writes file edges from resolved constants (concerns, lib, the API acronym); gems are dropped', () => {
    expect(run().status).toBe('done');
    expect(edges()).toEqual([
      ['app/controllers/api/v1/users_controller.rb', 'app/controllers/application_controller.rb', 1],
      ['app/controllers/api/v1/users_controller.rb', 'app/models/user.rb', 1],
      ['app/controllers/application_controller.rb', 'app/controllers/concerns/authentication.rb', 1],
      ['app/controllers/concerns/authentication.rb', 'app/models/user.rb', 1],
      ['app/controllers/users_controller.rb', 'app/controllers/application_controller.rb', 1],
      ['app/controllers/users_controller.rb', 'app/models/user.rb', 1],
      ['app/models/user.rb', 'app/models/application_record.rb', 1],
      ['app/models/user.rb', 'app/models/concerns/trackable.rb', 1],
      ['app/models/user.rb', 'app/services/welcome_service.rb', 1],
      ['app/services/welcome_service.rb', 'lib/formatter/name.rb', 1],
      ['config/application.rb', 'config/boot.rb', 1], // require_relative
    ]);
  });

  it('Architecture shows app/controllers → app/models → app/services edges', () => {
    expect(run().status).toBe('done');
    const pairs = getModuleGraph(db, fixture.headSha).edges.map((e) => [e.from, e.to]);
    expect(pairs).toEqual(
      expect.arrayContaining([
        ['app/controllers', 'app/models'],
        ['app/models', 'app/services'],
        ['app/services', 'lib/formatter'],
      ]),
    );
    expect(pairs).toHaveLength(3);
  });

  it('the transform stage reports the per-app constant counts', () => {
    expect(run().status).toBe('done');
    const completed = posted.find((e) => e.type === WORKER_MSG.STAGE_COMPLETED && e.stage === 'transform');
    // 10 references resolve (2 + 1 + 1 + 2 + 3 + 1 over the app files); gem and stdlib constants do not.
    expect(completed.stats.rails).toEqual([{ root: '', resolved: 10, unresolved: expect.any(Number) }]);
    expect(completed.stats.rails[0].unresolved).toBeGreaterThan(0);
  });
});
