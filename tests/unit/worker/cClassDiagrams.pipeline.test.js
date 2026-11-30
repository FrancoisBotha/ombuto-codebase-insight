// C and C++ class members and type references end to end (CCPP-006, epic 53
// FR-260) on tests/fixtures/parse/c/members/ and tests/fixtures/parse/cpp/members/:
// Extract files writes struct / union / class fields, bases, member return
// types and friends as raw_symbol and raw_type_ref rows, Transform resolves
// them into metric_type_edge, and the class diagram shows C++ inheritance and
// composition (out-of-line members from the source file as rows of their
// header's class) and C struct composition (a typedef'd field through its
// struct); the module API lists the C++ classes of a namespace with their
// bases, access and virtual kept.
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

const PARSE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse');

function filesUnder(dir, prefix = '') {
  const out = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, filesUnder(path.join(dir, entry.name), rel));
    else out[rel] = fs.readFileSync(path.join(dir, entry.name), 'utf8');
  }
  return out;
}

/** A repo of the fixture folder's files, analysed by Extract files and Transform. */
function analysedRepo(fixture) {
  const h = {};
  beforeAll(async () => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-cmembers-'));
    const git = simpleGit(h.dir);
    await git.init();
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    await git.addConfig('core.autocrlf', 'false');
    for (const [rel, content] of Object.entries(filesUnder(path.join(PARSE, fixture)))) {
      fs.mkdirSync(path.join(h.dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, rel), content);
    }
    await git.raw(['add', '-f', '--', '.']);
    await git.commit('fixture');
    h.head = (await git.revparse(['HEAD'])).trim();
    const grammars = await loadGrammars({ languages: ['c', 'cpp'] });
    h.userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    h.db = openInsightDb(h.dir, { userDataPath: h.userDataPath });
    const run = runPipeline({
      db: h.db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) },
        { id: 'transform', label: 'Transform', run: (ctx) => transformCommit(ctx) },
      ],
      post: () => {},
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.head, branch: 'main' },
    });
    expect(run.status, run.error).toBe('done');
  });
  afterAll(() => {
    if (h.db?.open) h.db.close();
    if (h.userDataPath) fs.rmSync(h.userDataPath, { recursive: true, force: true });
    if (h.dir) fs.rmSync(h.dir, { recursive: true, force: true });
  });
  return h;
}

const typeEdges = (h) =>
  h.db
    .prepare(
      `SELECT f.qualified_name AS f, e.kind, t.qualified_name AS t, e.ref_count FROM metric_type_edge e
         JOIN raw_symbol f ON f.id = e.from_symbol_id JOIN raw_symbol t ON t.id = e.to_symbol_id
        WHERE e.commit_sha = ? ORDER BY f.qualified_name, e.kind, t.qualified_name`,
    )
    .all(h.head)
    .map((r) => [r.f, r.kind, r.t, r.ref_count]);

const rowsOf = (box) => box.rows.map((r) => [r.kind, r.label, r.visibility, r.source.path]);

describe('C fixture · struct and union fields, struct composition (CCPP-006 AC 2, 3)', () => {
  const h = analysedRepo('c/members');

  it('writes struct and union fields as field symbols of their type, with their types as written', () => {
    const fields = h.db
      .prepare(
        `SELECT p.name AS parent, s.name, s.type_text FROM raw_symbol s JOIN raw_symbol p ON p.id = s.parent_id
          WHERE s.kind = 'field' ORDER BY p.name, s.start_line`,
      )
      .all()
      .map((r) => [r.parent, r.name, r.type_text]);
    expect(fields).toEqual([
      ['point', 'x', 'int'],
      ['point', 'y', 'int'],
      ['rect', 'origin', 'struct point'],
      ['rect', 'size', 'point_t'],
      ['rect', 'tag', 'union value'],
      ['rect', 'next', 'struct rect *'],
      ['rect', 'count', 'size_t'],
      ['rect', 'flags', 'int'],
      ['rect', 'mask', 'unsigned'],
      ['value', 'i', 'int'],
      ['value', 'd', 'double'],
      ['value', 'at', 'struct point'],
    ]);
  });

  it('feeds metric_type_edge: fields typed by a repo struct or union (also through a typedef in the header) are associations', () => {
    expect(typeEdges(h)).toEqual([
      ['rect', 'association', 'point', 2],
      ['rect', 'association', 'rect', 1],
      ['rect', 'association', 'value', 1],
      ['value', 'association', 'point', 1],
    ]);
  });

  it('class diagram: structs and the union are boxes with their fields, joined by composition edges', () => {
    const d = getDiagram(h.db, h.head, 'class', { kind: 'folder', path: '' });
    const boxes = Object.fromEntries(d.boxes.map((b) => [b.label, b]));
    expect(Object.keys(boxes).sort()).toEqual(['point', 'rect', 'value']);
    expect(boxes.value).toMatchObject({ kind: 'union', stereotype: 'union' });
    expect(boxes.rect).toMatchObject({ kind: 'struct', stereotype: 'struct', size: 7 });
    expect(boxes.rect.rows.map((r) => [r.label, r.type])).toEqual([
      ['origin', 'struct point'],
      ['size', 'point_t'],
      ['tag', 'union value'],
      ['next', 'struct rect *'],
      ['count', 'size_t'],
      ['flags', 'int'],
      ['mask', 'unsigned'],
    ]);
    expect(d.edges.map((e) => [e.kind, e.from, e.to]).sort()).toEqual(
      [
        ['association', boxes.rect.id, boxes.point.id],
        ['association', boxes.rect.id, boxes.rect.id],
        ['association', boxes.rect.id, boxes.value.id],
        ['association', boxes.value.id, boxes.point.id],
      ].sort(),
    );
  });
});

describe('C++ fixture · bases, fields, methods and friends (CCPP-006 AC 1, 3)', () => {
  const h = analysedRepo('cpp/members');

  it('writes bases, field types, member return types and friends as raw_type_ref rows', () => {
    const rows = h.db
      .prepare(
        `SELECT s.qualified_name, r.kind, r.target_name FROM raw_type_ref r JOIN raw_symbol s ON s.id = r.symbol_id
          WHERE s.kind IN ('class', 'struct') ORDER BY s.qualified_name, r.line, r.id`,
      )
      .all()
      .map((r) => [r.qualified_name, r.kind, r.target_name]);
    expect(rows).toEqual([
      ['geo::Circle', 'extends', 'Shape'],
      ['geo::Circle', 'extends', 'Tracked'],
      ['geo::Circle', 'friend', 'Inspector'],
      ['geo::Named', 'return_type', 'std::string'],
      ['geo::Scene', 'return_type', 'Circle'],
      ['geo::Shape', 'extends', 'Named'],
      ['geo::Shape', 'return_type', 'Point'],
    ]);
    const circle = h.db.prepare(`SELECT type_text FROM raw_symbol WHERE qualified_name = 'geo::Circle'`).get();
    expect(circle.type_text).toBe('public Shape, protected virtual Tracked');
  });

  it('feeds metric_type_edge: bases are extends, fields, methods (also out of line) and friends associations', () => {
    expect(typeEdges(h)).toEqual([
      ['geo::Circle', 'association', 'geo::Inspector', 1],
      ['geo::Circle', 'association', 'geo::Point', 1],
      ['geo::Circle', 'extends', 'geo::Shape', 1],
      ['geo::Circle', 'extends', 'geo::Tracked', 1],
      ['geo::Scene', 'association', 'geo::Circle', 3],
      ['geo::Scene', 'association', 'geo::Shape', 1],
      ['geo::Shape', 'association', 'geo::Point', 3],
      ['geo::Shape', 'extends', 'geo::Named', 1],
    ]);
  });

  it('class diagram: inheritance and composition, fields and methods as rows, out-of-line members from the source', () => {
    const d = getDiagram(h.db, h.head, 'class', { kind: 'folder', path: '' });
    const boxes = Object.fromEntries(d.boxes.map((b) => [b.label, b]));
    expect(Object.keys(boxes).sort()).toEqual(['Circle', 'Inspector', 'Named', 'Point', 'Scene', 'Shape', 'Tracked']);
    expect(boxes.Point).toMatchObject({ kind: 'struct', stereotype: 'struct' });
    expect(rowsOf(boxes.Shape)).toEqual([
      ['field', 'origin_', 'protected', 'include/shape.hpp'],
      ['method', 'Shape', null, 'src/scene.cpp'],
      ['method', 'origin', null, 'src/scene.cpp'],
    ]);
    expect(rowsOf(boxes.Circle)).toEqual([
      ['method', 'Circle', 'public', 'include/scene.hpp'],
      ['method', 'area', 'public', 'include/scene.hpp'],
      ['method', 'name', 'public', 'include/scene.hpp'],
      ['method', 'center', 'public', 'include/scene.hpp'],
      ['field', 'radius_', 'private', 'include/scene.hpp'],
    ]);
    expect(rowsOf(boxes.Scene)).toEqual([
      ['field', 'shapes_', 'private', 'include/scene.hpp'],
      ['field', 'focus_', 'private', 'include/scene.hpp'],
      ['method', 'add', null, 'src/scene.cpp'],
      ['method', 'largest', null, 'src/scene.cpp'],
    ]);
    expect(boxes.Scene.rows.find((r) => r.label === 'focus_').type).toBe('Circle *');
    expect(boxes.Scene.rows.find((r) => r.label === 'largest').type).toBe('const Circle *');
    expect(d.edges.map((e) => [e.kind, e.from, e.to]).sort()).toEqual(
      [
        ['extends', boxes.Shape.id, boxes.Named.id],
        ['association', boxes.Shape.id, boxes.Point.id],
        ['extends', boxes.Circle.id, boxes.Shape.id],
        ['extends', boxes.Circle.id, boxes.Tracked.id],
        ['association', boxes.Circle.id, boxes.Point.id],
        ['association', boxes.Circle.id, boxes.Inspector.id],
        ['association', boxes.Scene.id, boxes.Shape.id],
        ['association', boxes.Scene.id, boxes.Circle.id],
      ].sort(),
    );
  });

  it('module API: lists the classes of the namespace by qualified name, with their bases', () => {
    const d = getDiagram(h.db, h.head, 'module_api', { kind: 'module', path: 'include' });
    const api = d.boxes.find((b) => b.id === 'api:include');
    const rows = Object.fromEntries(api.rows.map((r) => [r.label, r]));
    expect(api.rows.map((r) => r.label)).toEqual(['geo::Circle', 'geo::Scene', 'geo::Inspector', 'geo::Point', 'geo::Tracked', 'geo::Named', 'geo::Shape']);
    expect(rows['geo::Circle']).toMatchObject({ kind: 'class', type: ': public Shape, protected virtual Tracked' });
    expect(rows['geo::Shape']).toMatchObject({ kind: 'class', type: ': public Named' });
    expect(rows['geo::Point']).toMatchObject({ kind: 'struct', type: null });
  });
});
