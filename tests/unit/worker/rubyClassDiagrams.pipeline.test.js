// Ruby class members and type references end to end (RUBY-005, epic 30
// FR-181) on the plain gem fixture (tests/fixtures/parse/ruby/gem/): Extract
// files writes attr_* fields and extends / mixin raw_type_ref rows, Transform
// resolves them into metric_type_edge (superclass → extends, include →
// implements on the module), and the class and module API diagrams show the
// superclasses, mixins and fields. Shop::Item is reopened in item_ext.rb: the
// class diagram merges it into one box by qualified name, without counting a
// type, a member or an edge twice.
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
import { getDiagram, listDiagrams } from '../../../src/main/diagrams/diagramQueries.js';

const GEM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/ruby/gem');

function gemFiles(dir = GEM, prefix = '') {
  const out = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, gemFiles(path.join(dir, entry.name), rel));
    else out[rel] = fs.readFileSync(path.join(dir, entry.name), 'utf8');
  }
  return out;
}

describe('Ruby plain gem · class members, type edges and diagrams', () => {
  const h = {};

  beforeAll(async () => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-rbgem-'));
    const git = simpleGit(h.dir);
    await git.init();
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    await git.addConfig('core.autocrlf', 'false');
    for (const [rel, content] of Object.entries(gemFiles())) {
      fs.mkdirSync(path.join(h.dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, rel), content);
    }
    await git.raw(['add', '-f', '--', '.']);
    await git.commit('gem');
    h.head = (await git.revparse(['HEAD'])).trim();
    const grammars = await loadGrammars({ languages: ['ruby'] });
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

  it('writes the superclass and the mixins as raw_type_ref rows on the class', () => {
    const rows = h.db
      .prepare(
        `SELECT s.qualified_name, r.kind, r.target_name FROM raw_type_ref r JOIN raw_symbol s ON s.id = r.symbol_id
          ORDER BY s.qualified_name, r.line, r.id`,
      )
      .all()
      .map((r) => [r.qualified_name, r.kind, r.target_name]);
    expect(rows).toEqual([
      ['Greeter::Hello', 'extends', 'Base'],
      ['Shop::Item', 'extends', 'Base'],
      ['Shop::Item', 'mixin', 'Priceable'],
      ['Shop::Item', 'mixin', 'Comparable'],
    ]);
  });

  it('writes attr_* names as field symbols of their class', () => {
    const fields = h.db
      .prepare(
        `SELECT s.qualified_name, s.visibility, p.qualified_name AS parent FROM raw_symbol s JOIN raw_symbol p ON p.id = s.parent_id
          WHERE s.kind = 'field' ORDER BY s.qualified_name, s.start_line`,
      )
      .all()
      .map((r) => [r.qualified_name, r.visibility, r.parent]);
    expect(fields).toEqual([
      ['Shop::Base#id', 'public', 'Shop::Base'],
      ['Shop::Item#name', 'public', 'Shop::Item'],
      ['Shop::Item#name', 'public', 'Shop::Item'],
      ['Shop::Item#note', 'public', 'Shop::Item'],
      ['Shop::Priceable#price', 'public', 'Shop::Priceable'],
    ]);
  });

  it('feeds metric_type_edge: the superclass as extends, the repo mixin as implements, Comparable external', () => {
    const edges = h.db
      .prepare(
        `SELECT f.qualified_name AS f, e.kind, t.qualified_name AS t, e.from_path, e.to_path FROM metric_type_edge e
           JOIN raw_symbol f ON f.id = e.from_symbol_id JOIN raw_symbol t ON t.id = e.to_symbol_id
          WHERE e.commit_sha = ? ORDER BY e.kind, t.qualified_name`,
      )
      .all(h.head)
      .map((r) => [r.f, r.kind, r.t, r.from_path, r.to_path]);
    expect(edges).toEqual([
      ['Greeter::Hello', 'extends', 'Greeter::Base', 'lib/greeter/hello.rb', 'lib/greeter/hello.rb'],
      ['Shop::Item', 'extends', 'Shop::Base', 'lib/shop/item.rb', 'lib/shop/base.rb'],
      ['Shop::Item', 'implements', 'Shop::Priceable', 'lib/shop/item.rb', 'lib/shop/priceable.rb'],
    ]);
    const counts = h.db.prepare('SELECT module_path, ref_count, resolved_count, external_count FROM metric_type_ref_count WHERE commit_sha = ? ORDER BY module_path').all(h.head);
    expect(counts).toEqual([
      { module_path: 'lib/greeter', ref_count: 1, resolved_count: 1, external_count: 0 },
      { module_path: 'lib/shop', ref_count: 3, resolved_count: 2, external_count: 1 },
    ]);
  });

  it('class diagram: Ruby modules are boxes, the superclass and mixin are edges, fields and methods are rows', () => {
    const d = getDiagram(h.db, h.head, 'class', { kind: 'module', path: 'lib/shop' });
    const boxes = Object.fromEntries(d.boxes.map((e) => [e.label, e]));
    expect(Object.keys(boxes).sort()).toEqual(['Base', 'Item', 'Priceable', 'Shop']);
    expect(boxes.Priceable).toMatchObject({ kind: 'module', stereotype: 'module' });
    expect(boxes.Item).toMatchObject({ kind: 'class', stereotype: null, source: { path: 'lib/shop/item.rb' } });
    expect(boxes.Priceable.rows.map((r) => [r.kind, r.label])).toEqual([
      ['field', 'price'],
      ['method', 'total'],
    ]);
    expect(boxes.Base.rows.map((r) => [r.kind, r.label, r.visibility])).toEqual([
      ['field', 'id', 'public'],
      ['method', 'initialize', 'private'],
    ]);
    expect(d.edges.map((e) => [e.kind, e.from, e.to])).toEqual(
      expect.arrayContaining([
        ['extends', boxes.Item.id, boxes.Base.id],
        ['implements', boxes.Item.id, boxes.Priceable.id],
      ]),
    );
    expect(d.edges).toHaveLength(2);
    expect(d.completeness.notes.find((n) => n.key === 'type_refs_unresolved')).toMatchObject({ count: 1 });
  });

  it('class diagram: the reopened class is one box with the members of both files, each once', () => {
    const d = getDiagram(h.db, h.head, 'class', { kind: 'module', path: 'lib/shop' });
    const items = d.boxes.filter((e) => e.label === 'Item');
    expect(items).toHaveLength(1);
    const item = items[0];
    expect(item.id).toBe('type:lib/shop/item.rb#Shop::Item');
    expect(item.rows.map((r) => [r.kind, r.label, r.source.path])).toEqual([
      ['field', 'name', 'lib/shop/item.rb'],
      ['method', 'initialize', 'lib/shop/item.rb'],
      ['method', '<=>', 'lib/shop/item.rb'],
      ['field', 'note', 'lib/shop/item_ext.rb'],
      ['method', 'label', 'lib/shop/item_ext.rb'],
    ]);
    expect(item.size).toBe(5);
    // `module Shop` opens every file: one box
    expect(d.boxes.filter((e) => e.label === 'Shop')).toHaveLength(1);
    expect([d.boxes.length, d.edges.length]).toEqual([4, 2]);
    const card = listDiagrams(h.db, h.head).groups.find((g) => g.type === 'class').diagrams.find((c) => c.scope.path === 'lib/shop');
    expect(card.counts).toEqual({ types: 4, edges: 2 });
  });

  it('class diagram of the reopening file alone shows its own members', () => {
    const d = getDiagram(h.db, h.head, 'class', { kind: 'file', path: 'lib/shop/item_ext.rb' });
    const item = d.boxes.find((e) => e.label === 'Item');
    expect(item.rows.map((r) => r.label)).toEqual(['name', 'note', 'label']);
    expect(item.id).toBe('type:lib/shop/item_ext.rb#Shop::Item');
  });

  it('module API: lists the gem classes and modules once each, with superclass, mixins and fields over every definition', () => {
    const d = getDiagram(h.db, h.head, 'module_api', { kind: 'module', path: 'lib/shop' });
    const api = d.boxes.find((e) => e.id === 'api:lib/shop');
    const rows = Object.fromEntries(api.rows.map((r) => [r.label, r]));
    expect(api.rows.map((r) => r.label)).toEqual(['Shop', 'Shop::Base', 'Shop::Item', 'Shop::Priceable']);
    expect(rows['Shop::Item']).toMatchObject({ kind: 'class', type: '< Base; mixin Priceable, Comparable; attr name, note', source: { path: 'lib/shop/item.rb' } });
    expect(rows['Shop::Priceable']).toMatchObject({ kind: 'module', type: 'attr price' });
    expect(rows['Shop::Base']).toMatchObject({ kind: 'class', type: 'attr id' });
    expect(rows.Shop).toMatchObject({ kind: 'module', type: null });
    const card = listDiagrams(h.db, h.head).apiGroups[0].diagrams.find((c) => c.scope.path === 'lib/shop');
    expect(card.counts.symbols).toBe(4);
  });
});
