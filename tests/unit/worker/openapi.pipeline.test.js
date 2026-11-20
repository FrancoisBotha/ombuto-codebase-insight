// Extract files → raw_openapi_file / raw_openapi_operation and Transform →
// metric_route_doc (STAPI-007, epic 20 FR-142, NFR-040) on a fixture git repo
// with Express routes, a YAML OpenAPI 3 file, a JSON Swagger 2 file, an
// OpenAPI file over the size limit and YAML that is not OpenAPI.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const BIG_PADDING = `${'# padding\n'.repeat(60)}`;

const FILES = {
  'src/server.js': [
    "import express from 'express';",
    'const app = express();',
    "app.get('/v1/orders', listOrders);",
    "app.get('/v1/orders/:id', getOrder);",
    "app.delete('/v1/orders/:id', removeOrder);",
    "app.get('/api/users/:userId', getUser);",
    'function listOrders(req, res) {}',
    'function getOrder(req, res) {}',
    'function removeOrder(req, res) {}',
    'function getUser(req, res) {}',
    '',
  ].join('\n'),
  'api/openapi.yaml': [
    'openapi: 3.0.3',
    'servers:',
    '  - url: https://api.example.com/v1',
    'paths:',
    '  /orders:',
    '    get:',
    '      operationId: listOrders',
    '  /orders/{orderId}:',
    "    $ref: '#/components/pathItems/Order'",
    '  /refunds:',
    '    post:',
    '      operationId: createRefund',
    '      requestBody:',
    "        $ref: 'https://schemas.example.com/refund.json'",
    'components:',
    '  pathItems:',
    '    Order:',
    '      get:',
    '        operationId: getOrder',
    '',
  ].join('\n'),
  'docs/swagger.json': JSON.stringify(
    { swagger: '2.0', basePath: '/api', paths: { '/users/{userId}': { get: { operationId: 'getUser' } } } },
    null,
    2,
  ),
  'legacy/openapi.yaml': `openapi: 3.0.0\npaths:\n  /legacy:\n    get: {}\n${BIG_PADDING}`,
  '.github/workflows/ci.yml': 'name: ci\non: push\n',
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-openapi-'));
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

describe('OpenAPI extraction and route matching (FR-142)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'yaml'] });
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

  // The big file is ~650 bytes; the small ones are well under 600.
  const extract = (ctx) => runExtractFiles(ctx, { grammars, openApiMaxBytes: 600 });
  let transformResult = null;
  const run = (stages = ['extract']) =>
    runPipeline({
      db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: extract },
        ...(stages.includes('transform') ? [{ id: 'transform', label: 'Transform', run: (ctx) => (transformResult = transformCommit(ctx)) }] : []),
      ],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
    });

  it('bumps EXTRACT_VERSION past the status assignment version so existing databases are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(11); // 11 = OpenAPI operations
  });

  it('writes one raw_openapi_file row per OpenAPI file, with status, prefixes and remote $ref count', async () => {
    await run();
    const files = db
      .prepare(
        `SELECT blob_sha, format, spec_version, status, base_paths, operation_count, remote_ref_count
           FROM raw_openapi_file ORDER BY blob_sha`,
      )
      .all();
    const bySha = new Map(files.map((f) => [f.blob_sha, f]));
    expect(files).toHaveLength(3);
    expect(bySha.get(repo.blobs.get('api/openapi.yaml'))).toMatchObject({
      format: 'openapi',
      spec_version: '3.0.3',
      status: 'parsed',
      base_paths: '["/v1"]',
      operation_count: 3,
      remote_ref_count: 1,
    });
    expect(bySha.get(repo.blobs.get('docs/swagger.json'))).toMatchObject({
      format: 'swagger',
      status: 'parsed',
      base_paths: '["/api"]',
      operation_count: 1,
      remote_ref_count: 0,
    });
    expect(bySha.get(repo.blobs.get('legacy/openapi.yaml'))).toMatchObject({ status: 'too_large', operation_count: 0 });
    expect(bySha.has(repo.blobs.get('.github/workflows/ci.yml'))).toBe(false);
  });

  it('writes raw_openapi_operation rows: blob, method, path as written, operation id and line', async () => {
    await run();
    const ops = db
      .prepare('SELECT method, path, operation_id, line FROM raw_openapi_operation WHERE blob_sha = ? ORDER BY id')
      .all(repo.blobs.get('api/openapi.yaml'));
    expect(ops).toEqual([
      { method: 'GET', path: '/orders', operation_id: 'listOrders', line: 6 },
      { method: 'GET', path: '/orders/{orderId}', operation_id: 'getOrder', line: 18 },
      { method: 'POST', path: '/refunds', operation_id: 'createRefund', line: 11 },
    ]);
  });

  it('is idempotent and counts OpenAPI rows in rows_written, also when the blobs are reused', async () => {
    const first = await run();
    const snapshot = () =>
      db.prepare('SELECT blob_sha, method, path, operation_id, line FROM raw_openapi_operation ORDER BY blob_sha, line').all();
    const after1 = snapshot();
    expect(after1).toHaveLength(4);
    const second = await run();
    expect(snapshot()).toEqual(after1);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });

  it('matches operations to raw_route in metric_route_doc, with servers / basePath prefixes and differently written parameters', async () => {
    await run(['extract', 'transform']);
    const rows = db
      .prepare(
        `SELECT d.status, d.method, d.path, d.route_file, d.openapi_file, r.path AS route_path, o.operation_id
           FROM metric_route_doc d
           LEFT JOIN raw_route r ON r.id = d.route_id
           LEFT JOIN raw_openapi_operation o ON o.id = d.openapi_operation_id
          WHERE d.commit_sha = ?
          ORDER BY d.status, d.method, d.path`,
      )
      .all(repo.headSha);
    expect(rows).toEqual([
      {
        status: 'declared_not_found',
        method: 'POST',
        path: '/v1/refunds',
        route_file: null,
        openapi_file: 'api/openapi.yaml',
        route_path: null,
        operation_id: 'createRefund',
      },
      {
        status: 'documented',
        method: 'GET',
        path: '/api/users/:userId',
        route_file: 'src/server.js',
        openapi_file: 'docs/swagger.json',
        route_path: '/api/users/:userId',
        operation_id: 'getUser',
      },
      {
        status: 'documented',
        method: 'GET',
        path: '/v1/orders',
        route_file: 'src/server.js',
        openapi_file: 'api/openapi.yaml',
        route_path: '/v1/orders',
        operation_id: 'listOrders',
      },
      {
        status: 'documented',
        method: 'GET',
        path: '/v1/orders/:id',
        route_file: 'src/server.js',
        openapi_file: 'api/openapi.yaml',
        route_path: '/v1/orders/:id',
        operation_id: 'getOrder',
      },
      {
        status: 'undocumented',
        method: 'DELETE',
        path: '/v1/orders/:id',
        route_file: 'src/server.js',
        openapi_file: null,
        route_path: '/v1/orders/:id',
        operation_id: null,
      },
    ]);
  });

  it('reports OpenAPI counts (too large files and remote $refs included) on the Transform stage', async () => {
    await run(['extract', 'transform']);
    expect(transformResult.stats.openapi).toMatchObject({
      files: 3,
      parsed: 2,
      tooLarge: 1,
      unparsed: 0,
      remoteRefs: 1,
      operations: 4,
      documented: 3,
      undocumented: 1,
      declaredNotFound: 1,
    });
  });

  it('replaces metric_route_doc rows on a re-run', async () => {
    await run(['extract', 'transform']);
    const count = () => db.prepare('SELECT count(*) AS n FROM metric_route_doc WHERE commit_sha = ?').get(repo.headSha).n;
    const n = count();
    await run(['extract', 'transform']);
    expect(count()).toBe(n);
  });
});
