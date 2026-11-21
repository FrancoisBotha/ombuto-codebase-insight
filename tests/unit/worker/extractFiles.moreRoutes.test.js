// Extract files writes the FLOW-009 routes (epic 27 FR-171): Go net/http and
// gin, Rust axum, Django URLconf and Koa land in raw_route like the Epic 19
// frameworks, so the route surface and the request flow route list pick them
// up with no change of their own.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { createDiagramContext } from '../../../src/main/diagrams/diagramContext.js';
import { buildRouteSurface } from '../../../src/main/diagrams/builders/routeSurface.js';
import { listRoutes, findRoute } from '../../../src/main/diagrams/builders/callData.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/routes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const FILES = {
  'cmd/server/main.go': read('nethttp.go'),
  'internal/api/router.go': read('gin.go'),
  'src/app.rs': read('axum.rs'),
  'shop/urls.py': read('django_urls.py'),
  'web/server.js': read('koa.js'),
};

describe('extractFiles · FLOW-009 routes reach the route diagrams', () => {
  let dir;
  let userDataPath;
  let db;
  let headSha;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-moreroutes-'));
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
    const grammars = await loadGrammars({ languages: ['go', 'rust', 'python', 'javascript'] });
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

  it('writes raw_route rows for every new framework', () => {
    const counts = Object.fromEntries(db.prepare('SELECT framework, count(*) AS n FROM raw_route GROUP BY framework').all().map((r) => [r.framework, r.n]));
    expect(counts).toEqual({ nethttp: 6, gin: 6, axum: 7, django: 7, koa: 7 });
  });

  it('lists the new routes on the route surface, handlers resolved where declared', () => {
    const surface = buildRouteSurface(createDiagramContext(db, headSha));
    expect(surface.frameworks).toEqual(['axum', 'django', 'gin', 'koa', 'nethttp']);
    expect(surface.counts.routes).toBe(33);
    const all = surface.prefixes.flatMap((g) => g.routes);
    expect(all).toContainEqual(expect.objectContaining({ framework: 'gin', method: 'GET', path: '/api/v1/users', handlerResolved: true }));
    expect(all).toContainEqual(expect.objectContaining({ framework: 'axum', method: 'DELETE', path: '/api/users/:id', handlerResolved: true }));
    expect(all).toContainEqual(expect.objectContaining({ framework: 'django', method: 'POST', path: '/api/v1/items', handlerResolved: true }));
  });

  it('offers them to the request flow diagrams (route list and route scope lookup)', () => {
    const ctx = createDiagramContext(db, headSha);
    const routes = listRoutes(ctx);
    expect(routes).toHaveLength(33);
    const route = findRoute(ctx, { kind: 'route', path: 'cmd/server/main.go', method: 'GET', route: '/users/{id}' });
    expect(route).toEqual(expect.objectContaining({ framework: 'nethttp', handler: 'getUser' }));
    expect(route.handlerSymbolId).not.toBeNull();
  });
});
