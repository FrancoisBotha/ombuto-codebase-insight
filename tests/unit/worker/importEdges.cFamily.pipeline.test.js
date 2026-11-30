// C includes end to end (CCPP-004, FR-259): a small CMake project committed to
// a fixture git repo goes through Extract files and Transform. raw_import holds
// the includes as include / include_system; metric_import_edge holds the file
// edges resolved relative to the file and against the CMake include root
// (lib/public); the Architecture module graph, its cycles and the Files
// dependency tab show them. System headers and missing headers have no edge.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { getModuleGraph, getFileDependencies } from '../../../src/main/queries/moduleQueries.js';

const FILES = {
  'CMakeLists.txt': [
    'cmake_minimum_required(VERSION 3.20)',
    'project(shop C)',
    'add_subdirectory(lib)',
    'add_executable(app app/main.c)',
    'target_link_libraries(app PRIVATE core)',
    '',
  ].join('\n'),
  'lib/CMakeLists.txt': [
    'add_library(core core/cart.c core/pricing.c)',
    'target_include_directories(core PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/public PRIVATE ${GENERATED_DIR})',
    '',
  ].join('\n'),
  'app/main.c': '#include <stdio.h>\n#include "shop/cart.h"\n\nint main(void) { return cart_total(); }\n',
  'lib/public/shop/cart.h': '#ifndef SHOP_CART_H\n#define SHOP_CART_H\n#include "shop/pricing.h"\nint cart_total(void);\n#endif\n',
  'lib/public/shop/pricing.h': '#pragma once\n#include <stddef.h>\n#include "../../core/cart_internal.h"\nint price_of(size_t n);\n',
  'lib/core/cart_internal.h': '#pragma once\nint cart_count(void);\n',
  'lib/core/cart.c': '#include <shop/cart.h>\n#include "cart_internal.h"\n#include "missing.h"\n\nint cart_total(void) { return cart_count(); }\nint cart_count(void) { return 1; }\n',
  'lib/core/pricing.c': '#include "shop/pricing.h"\n#include "shop/cart.h"\n\nint price_of(size_t n) { return (int)n; }\n',
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-imports-c-'));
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
  const blobs = new Map();
  for (const rec of (await git.raw(['ls-tree', '-r', '-z', 'HEAD'])).split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return { dir, headSha, blobs };
}

describe('C includes on a CMake fixture', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    fixture = await makeRepo();
    grammars = await loadGrammars({ languages: ['c'] });
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  const importsOf = (p) =>
    db
      .prepare('SELECT specifier, kind, imported_names, line FROM raw_import WHERE blob_sha = ? ORDER BY line, id')
      .all(fixture.blobs.get(p))
      .map((r) => [r.specifier, r.kind, r.imported_names, r.line]);
  const edges = () =>
    db
      .prepare('SELECT from_path, to_path, import_count FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path')
      .all(fixture.headSha)
      .map((r) => [r.from_path, r.to_path, r.import_count]);

  it('Extract files writes raw_import rows with kinds include and include_system', () => {
    expect(run().status).toBe('done');
    expect(importsOf('lib/core/cart.c')).toEqual([
      ['shop/cart.h', 'include_system', null, 1],
      ['cart_internal.h', 'include', null, 2],
      ['missing.h', 'include', null, 3],
    ]);
    expect(importsOf('lib/public/shop/pricing.h')).toEqual([
      ['stddef.h', 'include_system', null, 2],
      ['../../core/cart_internal.h', 'include', null, 3],
    ]);
  });

  it('Transform writes the include edges through the CMake include root; system and missing headers have none', () => {
    expect(run().status).toBe('done');
    expect(edges()).toEqual([
      ['app/main.c', 'lib/public/shop/cart.h', 1],
      ['lib/core/cart.c', 'lib/core/cart_internal.h', 1],
      ['lib/core/cart.c', 'lib/public/shop/cart.h', 1],
      ['lib/core/pricing.c', 'lib/public/shop/cart.h', 1],
      ['lib/core/pricing.c', 'lib/public/shop/pricing.h', 1],
      ['lib/public/shop/cart.h', 'lib/public/shop/pricing.h', 1],
      ['lib/public/shop/pricing.h', 'lib/core/cart_internal.h', 1],
    ]);
  });

  it('Architecture shows the include edges between modules, with the lib/core ↔ lib/public cycle', () => {
    expect(run().status).toBe('done');
    const graph = getModuleGraph(db, fixture.headSha, { includeTestOnly: true });
    expect(graph.edges.map((e) => [e.from, e.to, e.inCycle])).toEqual(
      expect.arrayContaining([
        ['app', 'lib/public', false],
        ['lib/core', 'lib/public', true],
        ['lib/public', 'lib/core', true],
      ]),
    );
    expect(graph.edges).toHaveLength(3);
    expect(graph.cycles).toEqual([{ cycleId: expect.any(Number), moduleCount: 2, edgeCount: 2 }]);
    const cycleOf = new Map(graph.modules.map((m) => [m.path, m.cycleId]));
    expect(cycleOf.get('lib/core')).toBe(graph.cycles[0].cycleId);
    expect(cycleOf.get('lib/public')).toBe(graph.cycles[0].cycleId);
    expect(cycleOf.get('app')).toBeNull();
  });

  it('dead code: include edges do not make .c files unimported or their exports unreferenced (C rules are CCPP-007)', () => {
    expect(run().status).toBe('done');
    const findings = db.prepare('SELECT path, reason FROM metric_dead_code WHERE commit_sha = ?').all(fixture.headSha);
    expect(findings).toEqual([]);
  });

  it('the Files dependency tab lists a header’s includes and includers', () => {
    expect(run().status).toBe('done');
    const deps = getFileDependencies(db, fixture.headSha, 'lib/public/shop/cart.h');
    expect(deps.modulePath).toBe('lib/public');
    expect(deps.inCycle).toBe(true);
    expect(deps.imports.map((d) => [d.path, d.modulePath, d.importCount])).toEqual([['lib/public/shop/pricing.h', 'lib/public', 1]]);
    expect(deps.importers.map((d) => [d.path, d.modulePath])).toEqual([
      ['app/main.c', 'app'],
      ['lib/core/cart.c', 'lib/core'],
      ['lib/core/pricing.c', 'lib/core'],
    ]);
  });
});
