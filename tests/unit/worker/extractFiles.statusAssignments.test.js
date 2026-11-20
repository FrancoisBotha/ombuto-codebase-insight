// Extract files writes guarded status assignments (STAPI-002, epic 20
// FR-137): one raw_status_assignment row per assignment of an enum member or
// string literal to a field under a guard on the same field (blob, enum,
// field, guard values as JSON, assigned value, function, line). Re-running
// is idempotent and the rows count towards rows_written, also when a later
// run reuses the blob. EXTRACT_VERSION is bumped so existing databases are
// re-parsed once (FR-105).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const FILES = {
  'src/order.ts': [
    'export function pay(o) {',
    '  o.status = OrderStatus.New;',
    '  if (o.status === OrderStatus.New) o.status = OrderStatus.Paid;',
    '}',
    '',
  ].join('\n'),
  'app/order.py': [
    'def step(order):',
    '    match order.status:',
    '        case "new" | "draft":',
    '            order.status = "paid"',
    '',
  ].join('\n'),
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-status-'));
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

describe('extractFiles · raw_status_assignment (FR-137)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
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
  const rowsOf = (p) =>
    db
      .prepare(
        `SELECT enum_name, field_name, guard_values, assigned_value, function_name, line
           FROM raw_status_assignment WHERE blob_sha = ? ORDER BY line, id`,
      )
      .all(repo.blobs.get(p));

  it('bumps EXTRACT_VERSION past the declared state machine version so existing databases are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(10); // 10 = guarded status assignments
  });

  it('writes guarded assignments only, with guard values as JSON', async () => {
    await run();
    expect(rowsOf('src/order.ts')).toEqual([
      { enum_name: 'OrderStatus', field_name: 'status', guard_values: '["New"]', assigned_value: 'Paid', function_name: 'pay', line: 3 },
    ]);
    expect(rowsOf('app/order.py')).toEqual([
      { enum_name: null, field_name: 'status', guard_values: '["new","draft"]', assigned_value: 'paid', function_name: 'step', line: 4 },
    ]);
  });

  it('is idempotent and counts status assignment rows in rows_written, also when the blobs are reused', async () => {
    const first = await run();
    const snapshot = () => db.prepare('SELECT * FROM raw_status_assignment ORDER BY blob_sha, line').all().map(({ id, ...r }) => r);
    const after1 = snapshot();
    expect(after1).toHaveLength(2);
    const second = await run();
    expect(snapshot()).toEqual(after1);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});
