// STRAC-003 (epic 48 FR-236): a module is a folder with at least one source or
// test file, and metric_module.loc / file_count count those files only.
// metric_file.module_path is unchanged. Every reader that joins a file to its
// module tolerates the missing metric_module row of a non-code folder.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { computeModuleGraph } from '../../../src/worker/transform/modules.js';
import { modulePathOf } from '../../../src/worker/transform/fileMetrics.js';
import { structureScore } from '../../../src/shared/report/healthScore.js';
import { getModuleDetail, getFileDependencies, getModuleGraph } from '../../../src/main/queries/moduleQueries.js';
import { createModuleSummaryService, readModuleFacts } from '../../../src/main/ai/moduleSummaries.js';
import { callTool } from '../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../src/main/ai/tools/toolsDb.js';
import { moduleGraphBuilder, importNeighbourhoodBuilder, cochangeBuilder } from '../../../src/main/diagrams/builders/structureGraphs.js';
import { openInsightDb } from '../../../src/shared/db/insightDb.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

describe('computeModuleGraph · code modules (STRAC-003)', () => {
  it('makes modules only of folders with a source or test file and counts only those files', () => {
    const g = computeModuleGraph({
      files: [
        { path: '.github/workflows/ci.yml', loc: 20, role: 'config' },
        { path: 'website/static/logo.svg', loc: 5, role: 'data' },
        { path: 'website/package-lock.json', loc: 9000, role: 'lockfile' },
        { path: 'website/package.json', loc: 30, role: 'manifest' },
        { path: 'website/index.js', loc: 12, role: 'source' },
        { path: 'pkg/a/index.js', loc: 10, role: 'source' },
        { path: 'pkg/a/a.test.js', loc: 4, role: 'test' },
        { path: 'pkg/a/README.md', loc: 50, role: 'docs' },
        { path: 'pkg/a/gen.js', loc: 700, role: 'generated' },
        { path: 'pkg/a/__snapshots__/a.snap', loc: 80, role: 'snapshot' },
        { path: 'pkg/a/data.csv', loc: 60, role: 'data' },
      ],
      edges: [
        { fromPath: 'pkg/a/index.js', toPath: 'website/static/logo.svg', importCount: 1 },
        { fromPath: 'pkg/a/index.js', toPath: 'website/index.js', importCount: 2 },
      ],
    });
    expect(g.modules.map((m) => [m.modulePath, m.fileCount, m.loc])).toEqual([
      ['pkg/a', 2, 14],
      ['website', 1, 12],
    ]);
    // An edge to a file of a non-code folder has no module to land on.
    expect(g.edges.map((e) => [e.fromModule, e.toModule, e.importCount])).toEqual([['pkg/a', 'website', 2]]);
  });
});

const FILES = [
  { path: '.github/workflows/ci.yml', content: 'on: push\njobs: {}\n' },
  { path: '.vscode/settings.json', content: '{\n  "a": 1\n}\n' },
  { path: 'website/static/logo.svg', content: '<svg>\n</svg>\n' },
  { path: 'website/package-lock.json', content: '{\n"x": 1,\n"y": 2,\n"z": 3\n}\n' },
  { path: 'website/docs.md', content: '# docs\n\ntext\n' },
  { path: 'src/a/index.js', content: "import '../b/b';\nexport const a = 1;\n" },
  { path: 'src/a/package.json', content: '{\n"name": "a"\n}\n' },
  { path: 'src/b/b.js', content: 'export const b = 2;\n' },
  { path: 'src/b/b.test.js', content: "import './b';\ntest('b', () => {});\n" },
];

describe('transform stage · code modules (STRAC-003)', () => {
  let t;
  let db;
  const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const ins = db.prepare("INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, 'static', NULL, 1)");
    ins.run(blob('src/a/index.js'), '../b/b');
    ins.run(blob('src/b/b.test.js'), './b');
    const result = runPipeline({
      db,
      stages: [transformStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
    expect(result.status).toBe('done');
  });
  afterEach(() => t.cleanup());

  const modules = () => db.prepare('SELECT module_path, file_count, loc FROM metric_module WHERE commit_sha = ? ORDER BY module_path').all(COMMIT_A);
  const fileLoc = (p) => db.prepare('SELECT loc FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, p).loc;

  it('writes a metric_module row only for folders with a source or test file', () => {
    expect(modules().map((m) => m.module_path)).toEqual(['src/a', 'src/b']);
  });

  it('gives .github/workflows, .vscode and website/static no module row', () => {
    const paths = modules().map((m) => m.module_path);
    for (const p of ['.github', '.github/workflows', '.vscode', 'website', 'website/static']) expect(paths).not.toContain(p);
  });

  it('counts only source and test files in loc and file_count', () => {
    const rows = Object.fromEntries(modules().map((m) => [m.module_path, m]));
    expect(rows['src/a']).toEqual({ module_path: 'src/a', file_count: 1, loc: fileLoc('src/a/index.js') });
    expect(rows['src/b']).toEqual({ module_path: 'src/b', file_count: 2, loc: fileLoc('src/b/b.js') + fileLoc('src/b/b.test.js') });
  });

  it('leaves metric_file.module_path unchanged for every file', () => {
    const files = db.prepare('SELECT path, module_path FROM metric_file WHERE commit_sha = ? ORDER BY path').all(COMMIT_A);
    expect(files).toHaveLength(FILES.length);
    for (const f of files) expect(f.module_path).toBe(modulePathOf(f.path));
  });

  it('weights structureScore by the code LOC of the modules', () => {
    const rows = db.prepare('SELECT loc, cycle_id AS cycleId FROM metric_module WHERE commit_sha = ?').all(COMMIT_A);
    const s = structureScore(rows);
    expect(s.detail.modules).toBe(2);
    expect(s.detail.loc).toBe(fileLoc('src/a/index.js') + fileLoc('src/b/b.js') + fileLoc('src/b/b.test.js'));
  });

  describe('readers tolerate a missing metric_module row', () => {
    it('getModuleDetail returns the empty detail for a non-code folder', () => {
      expect(getModuleDetail(db, COMMIT_A, '.github/workflows')).toEqual({
        commitSha: COMMIT_A,
        path: '.github/workflows',
        module: null,
        imports: [],
        importedBy: [],
      });
    });

    it('getFileDependencies answers for a file whose folder has no module row', () => {
      const d = getFileDependencies(db, COMMIT_A, '.vscode/settings.json');
      expect(d).toMatchObject({ commitSha: COMMIT_A, path: '.vscode/settings.json', inCycle: false, cycleId: null, imports: [], importers: [] });
    });

    it('module summaries: no facts and an unknown_module answer, nothing counted', async () => {
      expect(readModuleFacts(db, COMMIT_A, 'website/static')).toBeNull();
      const service = createModuleSummaryService({
        openDb: () => openInsightDb(t.repoPath, { userDataPath: t.userDataPath }),
        resolveProvider: () => {
          throw new Error('no provider call expected');
        },
        currentRepo: () => ({ path: t.repoPath, repoId: 'r1', headSha: COMMIT_A }),
      });
      const res = await service.regenerateModuleSummary('website/static');
      expect(res).toMatchObject({ ok: false, code: 'unknown_module' });
      expect(service.countModulesToSummarise()).toMatchObject({ modules: 2, toSummarise: 2 });
    });

    it('metrics AI tools answer for a file of a non-code folder', async () => {
      const toolsDb = openToolsDb(t.repoPath, { userDataPath: t.userDataPath });
      try {
        const insights = await callTool('get_file_insights', { path: '.github/workflows/ci.yml' }, { db: toolsDb });
        expect(insights.ok).toBe(true);
        expect(insights.result.rows[0].path).toBe('.github/workflows/ci.yml');
        const hotspots = await callTool('list_hotspots', { path_prefix: '.github/' }, { db: toolsDb });
        expect(hotspots.ok).toBe(true);
        const modulesTool = await callTool('list_modules', { path_prefix: '.github' }, { db: toolsDb });
        expect(modulesTool.ok).toBe(true);
        expect(modulesTool.result.rows).toEqual([]);
      } finally {
        toolsDb.close();
      }
    });

    it('diagram builders skip non-code folders and answer for their files', () => {
      const ctx = { db, commitSha: COMMIT_A, isIncluded: () => true };
      const graph = moduleGraphBuilder.collect(ctx);
      expect(graph.elements.map((e) => e.id)).toEqual(['module:src/a', 'module:src/b']);
      expect(graph.edges.every((e) => e.from.startsWith('module:src/') && e.to.startsWith('module:src/'))).toBe(true);
      const imports = importNeighbourhoodBuilder.collect(ctx, { kind: 'file', path: '.vscode/settings.json' }, {});
      expect(imports.elements.map((e) => e.id)).toEqual(['file:.vscode/settings.json']);
      expect(imports.edges).toEqual([]);
      const cochange = cochangeBuilder.collect(ctx, { kind: 'module', path: 'website/static' }, {});
      expect(cochange).toMatchObject({ elements: [], edges: [] });
      expect(getModuleGraph(db, COMMIT_A).modules).toHaveLength(2);
    });
  });
});
