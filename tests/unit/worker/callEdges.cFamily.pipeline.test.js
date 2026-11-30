// C and C++ calls end to end (CCPP-005, epic 53 FR-260): the call fixtures
// (tests/fixtures/parse/calls/: calls.c + calls_util.c/.h, calls.cpp +
// shapes.h/.cpp) committed to a git repo go through Extract files → raw_call
// and Transform → metric_call_edge, then the call graph and flow reach show
// the C and C++ edges. `run` (C) and `main` (C++) are user entry points, so
// flow reach walks their calls (CCPP-008 adds C/C++ main detection).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { getDiagram } from '../../../src/main/diagrams/diagramQueries.js';
import { getFlowReach } from '../../../src/main/queries/flowQueries.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/calls');
const FILES = ['calls.c', 'calls_util.c', 'calls_util.h', 'calls.cpp', 'shapes.cpp', 'shapes.h'];
const at = (name) => `src/${name}`;

describe('C and C++ calls through Extract files and Transform', () => {
  let dir;
  let userDataPath;
  let db;
  let head;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-cfamily-calls-'));
    const git = simpleGit(dir);
    await git.init();
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    await git.addConfig('core.autocrlf', 'false');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    for (const f of FILES) fs.copyFileSync(path.join(FIXTURES, f), path.join(dir, 'src', f));
    await git.raw(['add', '-f', '--', '.']);
    await git.commit('fixture');
    head = (await git.revparse(['HEAD'])).trim();
    const grammars = await loadGrammars({ languages: ['c', 'cpp'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(dir, { userDataPath });
    const run = runPipeline({
      db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) },
        { id: 'transform', label: 'Transform', run: (ctx) => transformCommit(ctx) },
      ],
      post: () => {},
      startRun: { repoPath: dir, repoId: repoId(dir), headSha: head, branch: 'main', userEntryPoints: [`${at('calls.c')}#run`, `${at('calls.cpp')}#main`] },
    });
    expect(run.status, run.error).toBe('done');
  });
  afterAll(() => {
    if (db?.open) db.close();
    if (userDataPath) fs.rmSync(userDataPath, { recursive: true, force: true });
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const edges = () =>
    db
      .prepare(
        `SELECT f.qualified_name AS from_name, t.qualified_name AS to_name, e.to_path, e.resolution, e.call_count
         FROM metric_call_edge e
         JOIN raw_symbol f ON f.id = e.from_symbol_id
         JOIN raw_symbol t ON t.id = e.to_symbol_id
         WHERE e.commit_sha = ?
         ORDER BY e.from_path, from_name, e.to_path, to_name`,
      )
      .all(head)
      .map((r) => [r.from_name, r.to_name, r.to_path, r.resolution, r.call_count]);
  const edgesFrom = (from) => edges().filter((e) => e[0] === from).map((e) => e.slice(1));

  it('writes raw_call rows for C and C++ functions', () => {
    const n = (language) =>
      db.prepare('SELECT count(*) FROM raw_call c JOIN raw_blob b ON b.blob_sha = c.blob_sha WHERE b.language = ?').pluck().get(language);
    expect(n('c')).toBeGreaterThanOrEqual(9);
    expect(n('cpp')).toBeGreaterThanOrEqual(20);
  });

  it('writes C and C++ call edges', () => {
    expect(edgesFrom('run')).toEqual([
      ['twice', at('calls.c'), 'exact', 1],
      ['util_scale', at('calls_util.c'), 'import', 1],
    ]);
    expect(edgesFrom('main')).toEqual([['app::make', at('calls.cpp'), 'exact', 1]]);
    expect(edgesFrom('app::make')).toEqual(
      expect.arrayContaining([
        ['geo::Circle::Circle', at('shapes.cpp'), 'import', 3],
        ['geo::Circle::grow', at('shapes.cpp'), 'typed_receiver', 1],
        ['geo::unit', at('shapes.cpp'), 'import', 1],
      ]),
    );
    expect(edgesFrom('app::total')).toEqual([]); // virtual dispatch beyond the static type
  });

  it('shows the C++ calls in the call graph', () => {
    const d = getDiagram(db, head, 'call_graph', { kind: 'function', path: at('calls.cpp'), name: 'app::make' }, { depth: 1 });
    expect(d.available, d.reason).toBe(true);
    expect(d.nodes.map((n) => n.label)).toEqual(expect.arrayContaining(['app::make', 'main', 'geo::Circle::grow', 'geo::unit']));
    expect(d.edges.length).toBeGreaterThanOrEqual(4);
  });

  it('shows the C calls in the call graph', () => {
    const d = getDiagram(db, head, 'call_graph', { kind: 'function', path: at('calls.c'), name: 'run' }, { depth: 1 });
    expect(d.available, d.reason).toBe(true);
    expect(d.nodes.map((n) => n.label)).toEqual(expect.arrayContaining(['run', 'twice', 'util_scale']));
  });

  it('flow reach walks the C and C++ call edges into the other files', () => {
    const shapes = getFlowReach(db, head, at('shapes.cpp'));
    const fromMain = shapes.groups.flatMap((g) => g.entryPoints).find((e) => e.label === `${at('calls.cpp')}#main`);
    expect(fromMain).toMatchObject({ level: 'call', strong: true });
    const util = getFlowReach(db, head, at('calls_util.c'));
    const fromRun = util.groups.flatMap((g) => g.entryPoints).find((e) => e.label === `${at('calls.c')}#run`);
    expect(fromRun).toMatchObject({ level: 'call', strong: true });
  });
});
