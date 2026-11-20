// Extract files writes declared state machines (STAPI-001, epic 20 FR-136):
// one raw_state_machine row per XState / Python transitions definition (blob,
// kind, name, initial state, state names as JSON, line) and one
// raw_state_transition row per event, source and target. Re-running is
// idempotent and the rows count towards rows_written, also when a later run
// reuses the blob. EXTRACT_VERSION is bumped so existing databases are
// re-parsed once (FR-105).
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

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/stateMachines');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

const FILES = {
  'src/traffic.ts': read('traffic.ts'),
  'src/door.js': read('door.js'),
  'app/order.py': read('order.py'),
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-states-'));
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

describe('extractFiles · raw_state_machine / raw_state_transition (FR-136)', () => {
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
  const machinesOf = (p) =>
    db
      .prepare('SELECT id, kind, name, initial_state, state_names, line FROM raw_state_machine WHERE blob_sha = ? ORDER BY line, id')
      .all(repo.blobs.get(p));
  const transitionsOf = (machineId) =>
    db
      .prepare('SELECT event, source_state, target_state, line FROM raw_state_transition WHERE machine_id = ? ORDER BY line, id')
      .all(machineId);

  it('bumps EXTRACT_VERSION past the route versions so existing databases are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(9); // 9 = declared state machines
  });

  it('writes XState machines with dotted nested state names and their transitions', async () => {
    await run();
    const machines = machinesOf('src/traffic.ts');
    expect(machines.map((m) => [m.kind, m.name, m.initial_state])).toEqual([
      ['xstate', 'traffic', 'green'],
      ['xstate', 'partial', 'idle'],
      ['xstate', 'fetch', 'idle'],
    ]);
    expect(JSON.parse(machines[0].state_names)).toContain('red.walk');
    const rows = transitionsOf(machines[0].id);
    expect(rows).toHaveLength(7);
    expect(rows).toContainEqual(expect.objectContaining({ event: 'POWER_OUTAGE', source_state: '*', target_state: 'red.blinking' }));
    expect(rows).toContainEqual(expect.objectContaining({ event: 'RESET', source_state: 'red', target_state: 'red.stop' }));
  });

  it('writes Python transitions machines with wildcard, multi-source and internal transitions', async () => {
    await run();
    const machines = machinesOf('app/order.py');
    expect(machines.map((m) => [m.kind, m.name])).toEqual([
      ['transitions', 'Order'],
      ['transitions', 'Document'],
      ['transitions', 'switch'],
    ]);
    expect(JSON.parse(machines[1].state_names)).toEqual([]);
    const rows = transitionsOf(machines[0].id).map((r) => [r.event, r.source_state, r.target_state]);
    expect(rows).toEqual(
      expect.arrayContaining([
        ['cancel', '*', 'cancelled'],
        ['refund', 'paid', 'cancelled'],
        ['refund', 'shipped', 'cancelled'],
        ['touch', 'paid', null],
      ]),
    );
  });

  it('is idempotent and counts state machine rows in rows_written, also when the blobs are reused', async () => {
    const first = await run();
    const snapshot = () =>
      db
        .prepare(
          `SELECT m.blob_sha, m.name, m.line, t.event, t.source_state, t.target_state, t.line AS tline
             FROM raw_state_machine m LEFT JOIN raw_state_transition t ON t.machine_id = m.id
            ORDER BY m.blob_sha, m.line, t.line, t.event, t.source_state`,
        )
        .all();
    const after1 = snapshot();
    expect(after1.length).toBeGreaterThan(0);
    const second = await run();
    expect(snapshot()).toEqual(after1);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});
