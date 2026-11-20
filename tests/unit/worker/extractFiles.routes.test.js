// Extract files writes HTTP routes (CALLG-004, epic 19 FR-130): raw_route rows
// (blob, framework, method, full path, handler symbol or NULL, handler text,
// line) for Express, Fastify and NestJS. Re-running is idempotent and the rows
// count towards rows_written, also when a later run reuses the blob.
// EXTRACT_VERSION is bumped so existing databases are re-parsed once.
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
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/routes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const FILES = {
  'src/server.js': read('express.js'),
  'src/fastify.ts': read('fastify.ts'),
  'src/users.controller.ts': read('nestjs.ts'),
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-routes-'));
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

describe('extractFiles · raw_route (FR-130)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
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
  const routesOf = (p) =>
    db
      .prepare(
        `SELECT r.framework, r.method, r.path, s.qualified_name AS handler, s.blob_sha AS handler_blob, r.handler_text, r.line
           FROM raw_route r LEFT JOIN raw_symbol s ON s.id = r.handler_symbol_id
          WHERE r.blob_sha = ? ORDER BY r.id`,
      )
      .all(repo.blobs.get(p));

  it('bumps EXTRACT_VERSION past the call-site version so existing databases are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(7); // 7 = raw_route; later tickets bump it again
  });

  it('writes Express routes with full paths and handler symbols from the same blob', async () => {
    await run();
    const rows = routesOf('src/server.js');
    expect(rows).toHaveLength(8);
    const blob = repo.blobs.get('src/server.js');
    expect(rows).toContainEqual(
      expect.objectContaining({ framework: 'express', method: 'GET', path: '/api/users/:id', handler: 'UserHandlers.show', handler_blob: blob }),
    );
    expect(rows).toContainEqual(
      expect.objectContaining({ framework: 'express', method: 'POST', path: '/login', handler: null, handler_text: '(req, res) => res.sendStatus(204)' }),
    );
  });

  it('writes Fastify and NestJS routes', async () => {
    await run();
    expect(routesOf('src/fastify.ts').map((r) => [r.method, r.path])).toContainEqual(['PUT', '/v1/items/:id']);
    const nest = routesOf('src/users.controller.ts');
    expect(nest).toHaveLength(7);
    expect(nest).toContainEqual(
      expect.objectContaining({ framework: 'nestjs', method: 'GET', path: '/users/:id', handler: 'UsersController.findOne' }),
    );
  });

  it('is idempotent and counts route rows in rows_written, also when the blobs are reused', async () => {
    const first = await run();
    const snapshot = () => db.prepare('SELECT blob_sha, framework, method, path, handler_text, line FROM raw_route ORDER BY blob_sha, line, method, path').all();
    const after1 = snapshot();
    expect(after1).toHaveLength(22);
    const second = await run();
    expect(snapshot()).toEqual(after1);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});
