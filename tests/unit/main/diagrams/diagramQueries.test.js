// Diagram models and the diagrams:list / diagrams:get queries (CDIAG-007,
// epic 17 FR-112, FR-118, FR-119). Seeded with fixture raw_* and metric_*
// rows written straight into a temp insight.db, the way the Transform,
// Dependencies and Extract history stages leave them: an SQL schema, types
// with members and type edges, docker-compose infrastructure, the module and
// import graphs, co-change pairs, a lockfile and a small branchy history.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import { listDiagrams, getDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import {
  DIAGRAM_TYPES,
  DIAGRAM_KIND,
  DEFAULT_BOX_LIMIT,
  DEFAULT_NODE_LIMIT,
  DEFAULT_GIT_COMMITS,
  GIT_GRAPH_MAX_COMMITS,
} from '../../../../src/shared/diagrams/diagramModel.js';
import { toMermaid, toPlantUml } from '../../../../src/shared/diagrams/diagramSource.js';
import { makeTempDb, seedCommit, seedSymbol, seedHistory, fakeBlobSha, COMMIT_A, COMMIT_B } from '../queries/seedInsightDb.js';

const blob = (path, commitSha = COMMIT_A) => fakeBlobSha(`${commitSha}:${path}`);

const FILES = [
  'db/001_init.sql',
  'db/002_more.sql',
  'legacy/old.sql',
  'legacy/old.ts',
  'src/models/user.ts',
  'src/models/order.ts',
  'src/api/server.ts',
  'src/util/log.ts',
  'docker-compose.yml',
  'package-lock.json',
].map((path) => ({ path, lines: 30 }));

const sha = (c) => c.repeat(40);
// c1 <- c2 <- c4 (merge of c2 and c3) <- HEAD (COMMIT_A); c3 branches off c1.
const HISTORY = [
  { sha: sha('1'), committedAt: 1_000, subject: 'init', parents: [] },
  { sha: sha('2'), committedAt: 2_000, subject: 'second', parents: [sha('1')] },
  { sha: sha('3'), committedAt: 2_500, subject: 'feature', parents: [sha('1')] },
  { sha: sha('4'), committedAt: 3_000, subject: 'Merge feature', parents: [sha('2'), sha('3')] },
  { sha: COMMIT_A, committedAt: 4_000, subject: 'head', parents: [sha('4')] },
];

function seedSql(db, commitSha) {
  const stmt = db.prepare(
    `INSERT INTO raw_sql_statement (blob_sha, ordinal, line, operation, schema_name, table_name, detail)
     VALUES (?, ?, ?, ?, NULL, ?, ?)`,
  );
  const s1 = Number(stmt.run(blob('db/001_init.sql', commitSha), 0, 1, 'create_table', 'users', '{}').lastInsertRowid);
  const s2 = Number(stmt.run(blob('db/001_init.sql', commitSha), 1, 10, 'create_table', 'orders', '{}').lastInsertRowid);
  stmt.run(blob('db/002_more.sql', commitSha), 0, 3, 'unparsed', null, '{"error":"syntax"}');
  stmt.run(blob('db/002_more.sql', commitSha), 1, 9, 'unparsed', 'x', '{"error":"syntax"}');
  // An unparsed statement in an excluded file is not counted.
  stmt.run(blob('legacy/old.sql', commitSha), 0, 1, 'unparsed', null, '{"error":"syntax"}');
  const s3 = Number(stmt.run(blob('legacy/old.sql', commitSha), 1, 5, 'create_table', 'legacy_t', '{}').lastInsertRowid);

  const t = db.prepare('INSERT INTO metric_sql_table (commit_sha, table_name, schema_name, path, line, statement_id) VALUES (?, ?, NULL, ?, ?, ?)');
  t.run(commitSha, 'users', 'db/001_init.sql', 1, s1);
  t.run(commitSha, 'orders', 'db/001_init.sql', 10, s2);
  t.run(commitSha, 'legacy_t', 'legacy/old.sql', 5, s3);
  const c = db.prepare(
    `INSERT INTO metric_sql_column (commit_sha, table_name, column_name, position, data_type, is_primary_key, is_unique, is_not_null, path, line, statement_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // Inserted out of position order: the model orders rows by position.
  c.run(commitSha, 'users', 'name', 3, 'text', 0, 0, 0, 'db/001_init.sql', 4, s1);
  c.run(commitSha, 'users', 'id', 1, 'integer', 1, 0, 1, 'db/001_init.sql', 2, s1);
  c.run(commitSha, 'users', 'email', 2, 'varchar(255)', 0, 1, 1, 'db/001_init.sql', 3, s1);
  c.run(commitSha, 'orders', 'id', 1, 'integer', 1, 0, 1, 'db/001_init.sql', 11, s2);
  c.run(commitSha, 'orders', 'user_id', 2, 'integer', 0, 0, 1, 'db/001_init.sql', 12, s2);
  c.run(commitSha, 'orders', 'coupon_id', 3, 'integer', 0, 0, 0, 'db/001_init.sql', 13, s2);
  c.run(commitSha, 'orders', 'total', 4, null, 0, 0, 0, 'db/001_init.sql', 14, s2);
  c.run(commitSha, 'legacy_t', 'id', 1, 'integer', 1, 0, 1, 'legacy/old.sql', 6, s3);
  const r = db.prepare(
    `INSERT INTO metric_sql_relation (commit_sha, relation_id, constraint_name, from_table, from_columns, to_table, to_columns, is_resolved, path, line, statement_id)
     VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  r.run(commitSha, 1, 'orders', '["user_id"]', 'users', '["id"]', 1, 'db/001_init.sql', 12, s2);
  r.run(commitSha, 2, 'orders', '["coupon_id"]', 'coupons', null, 0, 'db/001_init.sql', 13, s2);
  r.run(commitSha, 3, 'legacy_t', '["id"]', 'users', '["id"]', 1, 'legacy/old.sql', 6, s3);
}

function seedClasses(db, commitSha) {
  const ids = {};
  const sym = (key, path, s) => {
    ids[key] = seedSymbol(db, { blobSha: blob(path, commitSha), ...s });
    if (s.visibility || s.typeText) {
      db.prepare('UPDATE raw_symbol SET visibility = ?, type_text = ? WHERE id = ?').run(s.visibility ?? null, s.typeText ?? null, ids[key]);
    }
  };
  sym('User', 'src/models/user.ts', { kind: 'class', name: 'User', startLine: 3, endLine: 20, isExported: true });
  sym('User.email', 'src/models/user.ts', { kind: 'field', name: 'email', qualifiedName: 'User.email', parentId: ids.User, startLine: 5, visibility: 'private', typeText: 'string' });
  sym('User.id', 'src/models/user.ts', { kind: 'field', name: 'id', qualifiedName: 'User.id', parentId: ids.User, startLine: 4, visibility: 'public', typeText: 'number' });
  sym('User.save', 'src/models/user.ts', { kind: 'method', name: 'save', qualifiedName: 'User.save', parentId: ids.User, startLine: 7, endLine: 9, visibility: 'public', typeText: 'Promise<void>' });
  sym('Admin', 'src/models/user.ts', { kind: 'class', name: 'Admin', startLine: 22, endLine: 30 });
  sym('Role', 'src/models/user.ts', { kind: 'interface', name: 'Role', startLine: 32, endLine: 34 });
  // A top-level function is not a type box.
  sym('helper', 'src/models/user.ts', { kind: 'function', name: 'helper', startLine: 36, endLine: 38 });
  sym('Order', 'src/models/order.ts', { kind: 'class', name: 'Order', startLine: 2, endLine: 12 });
  sym('Order.owner', 'src/models/order.ts', { kind: 'field', name: 'owner', qualifiedName: 'Order.owner', parentId: ids.Order, startLine: 3, visibility: 'public', typeText: 'User' });
  sym('Server', 'src/api/server.ts', { kind: 'class', name: 'Server', startLine: 5, endLine: 40 });
  sym('Old', 'legacy/old.ts', { kind: 'class', name: 'Old', startLine: 1, endLine: 5 });

  const e = db.prepare(
    `INSERT INTO metric_type_edge (commit_sha, from_symbol_id, to_symbol_id, kind, ref_count, from_path, to_path, line)
     VALUES (?, ?, ?, ?, 1, ?, ?, ?)`,
  );
  e.run(commitSha, ids.Order, ids.User, 'association', 'src/models/order.ts', 'src/models/user.ts', 3);
  e.run(commitSha, ids.Admin, ids.User, 'extends', 'src/models/user.ts', 'src/models/user.ts', 22);
  e.run(commitSha, ids.Admin, ids.Role, 'implements', 'src/models/user.ts', 'src/models/user.ts', 22);
  e.run(commitSha, ids.Server, ids.User, 'association', 'src/api/server.ts', 'src/models/user.ts', 6);
  e.run(commitSha, ids.Old, ids.User, 'extends', 'legacy/old.ts', 'src/models/user.ts', 1);
  db.prepare(
    `INSERT INTO metric_type_ref_count (commit_sha, module_path, ref_count, resolved_count, external_count) VALUES (?, ?, ?, ?, ?)`,
  ).run(commitSha, 'src/models', 6, 4, 2);
  return ids;
}

function seedInfra(db, commitSha) {
  const node = db.prepare(
    `INSERT INTO raw_infra_node (blob_sha, ordinal, format, document, kind, name, namespace, image, ports, line, detail)
     VALUES (?, ?, 'compose', 0, ?, ?, NULL, ?, ?, ?, ?)`,
  );
  const b = blob('docker-compose.yml', commitSha);
  const web = Number(node.run(b, 0, 'service', 'web', 'nginx:1.25', '["8080:80"]', 2, '{"env":["API_URL"]}').lastInsertRowid);
  const dbNode = Number(node.run(b, 1, 'service', 'db', 'postgres:16', null, 8, '{}').lastInsertRowid);
  const data = Number(node.run(b, 2, 'volume', 'data', null, null, 14, '{}').lastInsertRowid);
  node.run(blob('legacy/old.ts', commitSha), 0, 'unparsed', null, null, null, 1, '{"error":"bad"}');
  const link = db.prepare('INSERT INTO raw_infra_link (node_id, kind, target, line, detail) VALUES (?, ?, ?, ?, ?)');
  const l1 = Number(link.run(web, 'depends_on', 'db', 4, '{}').lastInsertRowid);
  const l2 = Number(link.run(dbNode, 'volume', 'data', 10, '{"type":"volume"}').lastInsertRowid);
  const l3 = Number(link.run(web, 'depends_on', 'cache', 5, '{}').lastInsertRowid);
  const edge = db.prepare(
    `INSERT INTO metric_infra_edge (commit_sha, edge_id, kind, from_node_id, to_node_id, target, is_resolved, from_path, to_path, line, link_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'docker-compose.yml', ?, ?, ?)`,
  );
  edge.run(commitSha, 1, 'depends_on', web, dbNode, 'db', 1, 'docker-compose.yml', 4, l1);
  edge.run(commitSha, 2, 'depends_on', web, null, 'cache', 0, null, 5, l3);
  edge.run(commitSha, 3, 'volume', dbNode, data, 'data', 1, 'docker-compose.yml', 10, l2);
}

function seedStructure(db, commitSha) {
  const m = db.prepare(
    `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  m.run(commitSha, 'src/models', 2, 60, 1, 1, 0.5, 1, 1);
  m.run(commitSha, 'src/api', 1, 30, 0, 1, 1, 1, null);
  m.run(commitSha, 'src/util', 1, 10, 2, 1, 1 / 3, 1, 1);
  const me = db.prepare('INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle) VALUES (?, ?, ?, ?, ?)');
  me.run(commitSha, 'src/api', 'src/models', 2, 0);
  me.run(commitSha, 'src/models', 'src/util', 1, 1);
  me.run(commitSha, 'src/util', 'src/models', 1, 1);
  db.prepare('INSERT INTO metric_cycle (commit_sha, cycle_id, module_count, edge_count) VALUES (?, 1, 2, 2)').run(commitSha);
  const fe = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, ?)');
  fe.run(commitSha, 'src/api/server.ts', 'src/models/user.ts', 2);
  fe.run(commitSha, 'src/models/order.ts', 'src/models/user.ts', 1);
  fe.run(commitSha, 'src/models/user.ts', 'src/util/log.ts', 1);
  fe.run(commitSha, 'legacy/old.ts', 'src/models/order.ts', 1);
  const cc = db.prepare(
    `INSERT INTO metric_cochange (commit_sha, path_a, path_b, co_commits, support, confidence, has_import_edge) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  cc.run(commitSha, 'src/models/order.ts', 'src/models/user.ts', 4, 0.4, 0.8, 1);
  cc.run(commitSha, 'src/api/server.ts', 'src/models/order.ts', 2, 0.2, 0.5, 0);
  cc.run(commitSha, 'legacy/old.ts', 'src/models/order.ts', 3, 0.3, 0.9, 1);
  cc.run(commitSha, 'src/api/server.ts', 'src/util/log.ts', 2, 0.2, 0.4, 0);
}

function seedDependencies(db, commitSha) {
  const d = db.prepare(
    `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, advisory_count)
     VALUES (?, ?, 'npm', ?, ?, ?, ?, 'not_checked', ?)`,
  );
  d.run(commitSha, 'package-lock.json', 'react', '18.2.0', 1, 0, 1);
  d.run(commitSha, 'package-lock.json', 'vitest', '4.0.0', 1, 1, 0);
  d.run(commitSha, 'package-lock.json', 'loose-envify', '1.4.0', 0, 0, 0);
  d.run(commitSha, 'legacy/package-lock.json', 'left-pad', '1.0.0', 1, 0, 0);
}

/** A fully analysed commit: every stage done, exclusions ['legacy/**'] applied. */
function seedAll(db) {
  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    files: FILES,
    stages: { extract_history: { status: 'done' }, transform: { status: 'done' }, deps_secrets: { status: 'done' } },
  });
  db.prepare('UPDATE pipeline_run SET exclusions = ? WHERE id = ?').run('["legacy/**"]', runId);
  seedSql(db, COMMIT_A);
  const ids = seedClasses(db, COMMIT_A);
  seedInfra(db, COMMIT_A);
  seedStructure(db, COMMIT_A);
  seedDependencies(db, COMMIT_A);
  seedHistory(db, HISTORY);
  return { runId, ids };
}

describe('diagram model module', () => {
  it('defines and documents the shape in one module', () => {
    const text = fs.readFileSync(new URL('../../../../src/shared/diagrams/diagramModel.js', import.meta.url), 'utf8');
    for (const word of ['boxes', 'rows', 'nodes', 'edges', 'source', 'completeness', 'GIT_GRAPH_MAX_COMMITS']) expect(text).toContain(word);
    expect(DIAGRAM_TYPES).toEqual([
      'erd',
      'class',
      'infra',
      'module_graph',
      'import_neighbourhood',
      'cochange',
      'package_tree',
      'git_graph',
    ]);
    expect(DIAGRAM_KIND.erd).toBe('box');
    expect(DIAGRAM_KIND.module_graph).toBe('graph');
    expect(DIAGRAM_KIND.git_graph).toBe('git');
    expect(DEFAULT_BOX_LIMIT).toBe(150);
    expect(DEFAULT_NODE_LIMIT).toBe(300);
    expect(GIT_GRAPH_MAX_COMMITS).toBe(500);
    expect(DEFAULT_GIT_COMMITS).toBeLessThanOrEqual(GIT_GRAPH_MAX_COMMITS);
  });
});

describe('diagramQueries', () => {
  let ctx;
  beforeEach(() => {
    ctx = makeTempDb();
  });
  afterEach(() => ctx.cleanup());

  describe('diagrams:list', () => {
    it('lists the available diagrams grouped by type with source and counts', () => {
      seedAll(ctx.db);
      const list = listDiagrams(ctx.db, COMMIT_A);
      expect(list.commitSha).toBe(COMMIT_A);
      expect(list.groups.map((g) => g.type)).toEqual(DIAGRAM_TYPES);
      const group = (t) => list.groups.find((g) => g.type === t);
      for (const g of list.groups) {
        expect(g.available, g.type).toBe(true);
        expect(g.reason).toBeNull();
      }

      expect(group('erd').diagrams).toEqual([
        {
          type: 'erd',
          scope: { kind: 'repo', path: null },
          title: 'Database schema',
          source: '1 .sql file',
          counts: { tables: 2, columns: 7, relations: 1, unparsed: 2 },
        },
      ]);
      // One class diagram per module that has types, excluded files left out.
      expect(group('class').diagrams).toEqual([
        { type: 'class', scope: { kind: 'module', path: 'src/api' }, title: 'Classes in src/api', source: 'src/api', counts: { types: 1, edges: 0 } },
        { type: 'class', scope: { kind: 'module', path: 'src/models' }, title: 'Classes in src/models', source: 'src/models', counts: { types: 4, edges: 3 } },
      ]);
      expect(group('infra').diagrams).toEqual([
        {
          type: 'infra',
          scope: { kind: 'repo', path: null },
          title: 'Infrastructure',
          source: 'docker-compose.yml',
          counts: { nodes: 3, edges: 2, files: 1 },
        },
      ]);
      expect(group('module_graph').diagrams).toEqual([
        { type: 'module_graph', scope: { kind: 'repo', path: null }, title: 'Module graph', source: 'Module structure', counts: { modules: 3, edges: 3, cycles: 1 } },
      ]);
      // Generate-only types: available, with the scopes they take, no cards.
      expect(group('import_neighbourhood')).toMatchObject({ diagrams: [], scopes: ['file'] });
      expect(group('cochange')).toMatchObject({ diagrams: [], scopes: ['file', 'module'] });
      expect(group('package_tree').diagrams).toEqual([
        {
          type: 'package_tree',
          scope: { kind: 'lockfile', path: 'package-lock.json' },
          title: 'Packages in package-lock.json',
          source: 'package-lock.json',
          counts: { packages: 3, direct: 2, dev: 1 },
        },
      ]);
      expect(group('git_graph').diagrams).toEqual([
        {
          type: 'git_graph',
          scope: { kind: 'range', path: null },
          title: 'Git graph',
          source: 'main',
          counts: { commits: 5, total: 5 },
        },
      ]);
      // Each group carries its label and the stage it reads from.
      expect(group('erd')).toMatchObject({ label: expect.any(String), kind: 'box', stage: 'transform' });
      expect(group('package_tree').stage).toBe('deps_secrets');
      expect(group('git_graph').stage).toBe('extract_history');
    });

    it('marks types unavailable with a reason until their stage has finished', () => {
      seedCommit(ctx.db, {
        commitSha: COMMIT_B,
        files: FILES.map((f) => ({ ...f })),
        runStatus: 'running',
      });
      const list = listDiagrams(ctx.db, COMMIT_B);
      for (const g of list.groups) {
        expect(g.available, g.type).toBe(false);
        expect(typeof g.reason, g.type).toBe('string');
        expect(g.reason.length).toBeGreaterThan(0);
        expect(g.diagrams).toEqual([]);
      }
      expect(list.groups.find((g) => g.type === 'erd').reason).toMatch(/Transform/);
      expect(list.groups.find((g) => g.type === 'package_tree').reason).toMatch(/Dependencies/);
      expect(list.groups.find((g) => g.type === 'git_graph').reason).toMatch(/history/i);
    });

    it('unlocks each type independently: transform done, dependencies and history not', () => {
      seedCommit(ctx.db, {
        commitSha: COMMIT_A,
        files: FILES,
        stages: {
          extract_history: { status: 'skipped', error: 'Shallow clone' },
          transform: { status: 'done' },
          deps_secrets: { status: 'failed', error: 'boom' },
        },
      });
      seedStructure(ctx.db, COMMIT_A);
      const list = listDiagrams(ctx.db, COMMIT_A);
      const g = (t) => list.groups.find((x) => x.type === t);
      expect(g('module_graph').available).toBe(true);
      expect(g('import_neighbourhood').available).toBe(true);
      expect(g('package_tree')).toMatchObject({ available: false });
      expect(g('package_tree').reason).toMatch(/failed/);
      expect(g('git_graph').available).toBe(false);
      expect(g('git_graph').reason).toMatch(/Shallow clone/);
      // Co-change needs history as well as Transform.
      expect(g('cochange').available).toBe(false);
    });

    it('returns every group unavailable for an unknown commit', () => {
      const list = listDiagrams(ctx.db, COMMIT_B);
      expect(list.groups).toHaveLength(DIAGRAM_TYPES.length);
      expect(list.groups.every((g) => g.available === false && g.reason)).toBe(true);
    });
  });

  describe('diagrams:get', () => {
    let ids;
    beforeEach(() => {
      ({ ids } = seedAll(ctx.db));
    });

    it('builds the ERD: boxes with ordered column rows, PK / FK flags, relations and completeness', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'erd');
      expect(d).toMatchObject({ type: 'erd', kind: 'box', commitSha: COMMIT_A, available: true, reason: null, nodes: [], commits: [] });
      expect(d.boxes.map((b) => b.id)).toEqual(['table:orders', 'table:users']);
      const users = d.boxes.find((b) => b.id === 'table:users');
      expect(users).toMatchObject({ label: 'users', kind: 'table', source: { path: 'db/001_init.sql', line: 1 } });
      expect(users.rows.map((r) => [r.label, r.type, r.flags])).toEqual([
        ['id', 'integer', ['pk', 'not_null']],
        ['email', 'varchar(255)', ['unique', 'not_null']],
        ['name', 'text', []],
      ]);
      expect(users.rows[0].source).toEqual({ path: 'db/001_init.sql', line: 2 });
      const orders = d.boxes.find((b) => b.id === 'table:orders');
      expect(orders.rows.find((r) => r.label === 'user_id').flags).toEqual(['fk', 'not_null']);
      expect(d.edges).toEqual([
        expect.objectContaining({
          from: 'table:orders',
          to: 'table:users',
          kind: 'foreign_key',
          fromRow: 'table:orders.user_id',
          toRow: 'table:users.id',
          source: { path: 'db/001_init.sql', line: 12 },
        }),
      ]);
      expect(d.completeness).toMatchObject({ shown: 2, total: 2, truncated: false, limit: DEFAULT_BOX_LIMIT, edgesShown: 1, edgesTotal: 1 });
      expect(d.completeness.notes).toEqual([
        { key: 'statements_unparsed', count: 2, label: '2 statements not parsed' },
        { key: 'relations_unresolved', count: 1, label: '1 foreign key unresolved' },
      ]);
    });

    it('returns the largest elements plus shown / total counts over the box limit', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'erd', null, { limit: 1 });
      expect(d.boxes.map((b) => b.id)).toEqual(['table:orders']); // 4 columns beat 3
      expect(d.edges).toEqual([]);
      expect(d.completeness).toMatchObject({ shown: 1, total: 2, limit: 1, truncated: true, edgesShown: 0, edgesTotal: 1 });
      expect(d.completeness.notes).toContainEqual({ key: 'truncated', count: 1, label: 'showing 1 of 2' });
    });

    it('is deterministic: the same commit and options give the same model', () => {
      for (const [type, scope] of [
        ['erd', null],
        ['class', { kind: 'module', path: 'src/models' }],
        ['infra', null],
        ['module_graph', null],
        ['import_neighbourhood', { kind: 'file', path: 'src/models/order.ts' }],
        ['cochange', { kind: 'file', path: 'src/models/order.ts' }],
        ['package_tree', { kind: 'lockfile', path: 'package-lock.json' }],
        ['git_graph', null],
      ]) {
        const a = getDiagram(ctx.db, COMMIT_A, type, scope);
        const b = getDiagram(ctx.db, COMMIT_A, type, scope);
        expect(JSON.stringify(a), type).toBe(JSON.stringify(b));
        expect(a.available, type).toBe(true);
        // Edges are ordered by from, to, kind.
        const keys = a.edges.map((e) => `${e.from}\u0000${e.to}\u0000${e.kind}`);
        expect(keys, type).toEqual([...keys].sort());
      }
    });

    it('builds a class diagram per module with members, visibility and type edges', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'class', { kind: 'module', path: 'src/models' });
      expect(d).toMatchObject({ type: 'class', kind: 'box', scope: { kind: 'module', path: 'src/models' } });
      expect(d.boxes.map((b) => b.label)).toEqual(['Order', 'Admin', 'Role', 'User']);
      const user = d.boxes.find((b) => b.label === 'User');
      expect(user).toMatchObject({ kind: 'class', source: { path: 'src/models/user.ts', line: 3 } });
      expect(user.rows.map((r) => [r.label, r.kind, r.visibility, r.type])).toEqual([
        ['id', 'field', 'public', 'number'],
        ['email', 'field', 'private', 'string'],
        ['save', 'method', 'public', 'Promise<void>'],
      ]);
      expect(user.rows[1].source).toEqual({ path: 'src/models/user.ts', line: 5 });
      expect(d.boxes.find((b) => b.label === 'Role').kind).toBe('interface');
      const label = (id) => d.boxes.find((b) => b.id === id).label;
      expect(d.edges.map((e) => [label(e.from), label(e.to), e.kind])).toEqual([
        ['Order', 'User', 'association'],
        ['Admin', 'Role', 'implements'],
        ['Admin', 'User', 'extends'],
      ]);
      // Server -> User leaves the scope; it is counted, not drawn.
      expect(d.completeness.notes).toContainEqual({ key: 'type_refs_unresolved', count: 2, label: '2 type references unresolved' });
      expect(d.completeness.notes).toContainEqual({ key: 'edges_outside_scope', count: 1, label: '1 relation outside this scope' });
    });

    it('builds class diagrams for a folder and for a file', () => {
      const folder = getDiagram(ctx.db, COMMIT_A, 'class', { kind: 'folder', path: 'src' });
      expect(folder.boxes.map((b) => b.label)).toEqual(['Server', 'Order', 'Admin', 'Role', 'User']);
      expect(folder.edges).toHaveLength(4);
      const file = getDiagram(ctx.db, COMMIT_A, 'class', { kind: 'file', path: 'src/models/order.ts' });
      expect(file.boxes.map((b) => b.label)).toEqual(['Order']);
      expect(file.edges).toEqual([]);
      expect(file.scope).toEqual({ kind: 'file', path: 'src/models/order.ts' });
    });

    it('builds the infrastructure diagram from nodes and resolved edges', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'infra');
      expect(d.boxes.map((b) => [b.label, b.kind])).toEqual([
        ['web', 'service'],
        ['db', 'service'],
        ['data', 'volume'],
      ]);
      const web = d.boxes.find((b) => b.label === 'web');
      expect(web.source).toEqual({ path: 'docker-compose.yml', line: 2 });
      expect(web.rows.map((r) => [r.kind, r.label])).toEqual([
        ['image', 'nginx:1.25'],
        ['port', '8080:80'],
        ['env', 'API_URL'],
      ]);
      const label = (id) => d.boxes.find((b) => b.id === id).label;
      expect(d.edges.map((e) => [label(e.from), label(e.to), e.kind, e.source.line])).toEqual([
        ['web', 'db', 'depends_on', 4],
        ['db', 'data', 'volume', 10],
      ]);
      expect(d.completeness.notes).toContainEqual({ key: 'links_unresolved', count: 1, label: '1 link unresolved' });
    });

    it('builds the module graph with cycles marked', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'module_graph');
      expect(d).toMatchObject({ type: 'module_graph', kind: 'graph', boxes: [] });
      expect(d.nodes.map((n) => n.id)).toEqual(['module:src/api', 'module:src/models', 'module:src/util']);
      expect(d.nodes[1]).toMatchObject({ label: 'src/models', kind: 'module', ref: { kind: 'module', path: 'src/models' } });
      expect(d.nodes[1].attrs).toMatchObject({ loc: 60, fileCount: 2, inCycle: true });
      expect(d.edges.map((e) => [e.from, e.to, e.weight, e.attrs.inCycle])).toEqual([
        ['module:src/api', 'module:src/models', 2, false],
        ['module:src/models', 'module:src/util', 1, true],
        ['module:src/util', 'module:src/models', 1, true],
      ]);
    });

    it('omits test-only module edges by default and draws them dashed with includeTestOnly (epic 48 FR-237)', () => {
      ctx.db
        .prepare('INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle, test_only) VALUES (?, ?, ?, ?, 0, 1)')
        .run(COMMIT_A, 'src/util', 'src/api', 4);
      const byDefault = getDiagram(ctx.db, COMMIT_A, 'module_graph');
      expect(byDefault.edges.map((e) => [e.from, e.to])).toEqual([
        ['module:src/api', 'module:src/models'],
        ['module:src/models', 'module:src/util'],
        ['module:src/util', 'module:src/models'],
      ]);
      expect(byDefault.edges.every((e) => e.attrs.testOnly === false)).toBe(true);
      expect(toMermaid(byDefault).text).not.toContain('-.->');
      expect(toPlantUml(byDefault).text).not.toContain('[dashed]');
      // The card counts production edges only.
      const card = listDiagrams(ctx.db, COMMIT_A).groups.find((g) => g.type === 'module_graph').diagrams[0];
      expect(card.counts.edges).toBe(3);

      const withTests = getDiagram(ctx.db, COMMIT_A, 'module_graph', null, { includeTestOnly: true });
      const testEdge = withTests.edges.find((e) => e.from === 'module:src/util' && e.to === 'module:src/api');
      expect(testEdge).toMatchObject({ kind: 'imports', weight: 4, attrs: { inCycle: false, testOnly: true } });
      expect(withTests.edges).toHaveLength(4);

      const mermaid = toMermaid(withTests).text.split('\n').map((l) => l.trim());
      expect(mermaid.filter((l) => l.includes('-.->'))).toHaveLength(1);
      expect(mermaid.find((l) => l.includes('-.->'))).toMatch(/^\w+ -\.->\|"4"\| \w+$/);
      const plantuml = toPlantUml(withTests).text.split('\n');
      expect(plantuml.filter((l) => l.includes('-[dashed]->'))).toHaveLength(1);
      expect(plantuml.find((l) => l.includes('-[dashed]->'))).toMatch(/^\w+ -\[dashed\]-> \w+ : 4$/);
      // Production edges keep their arrows.
      expect(plantuml.filter((l) => l.includes('-[#c0392b]->'))).toHaveLength(2);
    });

    it('builds a file import neighbourhood at 1 and 2 hops', () => {
      const one = getDiagram(ctx.db, COMMIT_A, 'import_neighbourhood', { kind: 'file', path: 'src/models/order.ts' });
      // legacy/old.ts imports order.ts but is excluded.
      expect(one.nodes.map((n) => [n.label, n.attrs.hop])).toEqual([
        ['src/models/order.ts', 0],
        ['src/models/user.ts', 1],
      ]);
      expect(one.nodes[0]).toMatchObject({ kind: 'file', ref: { kind: 'file', path: 'src/models/order.ts' }, source: { path: 'src/models/order.ts', line: null } });
      expect(one.edges.map((e) => [e.from, e.to, e.kind])).toEqual([['file:src/models/order.ts', 'file:src/models/user.ts', 'imports']]);

      const two = getDiagram(ctx.db, COMMIT_A, 'import_neighbourhood', { kind: 'file', path: 'src/models/order.ts' }, { hops: 2 });
      expect(two.nodes.map((n) => [n.label, n.attrs.hop])).toEqual([
        ['src/api/server.ts', 2],
        ['src/models/order.ts', 0],
        ['src/models/user.ts', 1],
        ['src/util/log.ts', 2],
      ]);
      expect(two.edges).toHaveLength(3);
      // hops is clamped to 1..2
      const many = getDiagram(ctx.db, COMMIT_A, 'import_neighbourhood', { kind: 'file', path: 'src/models/order.ts' }, { hops: 5 });
      expect(many.nodes).toHaveLength(4);
    });

    it('builds the co-change graph for a file and a module with confidence weights and NO IMPORT marked', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'cochange', { kind: 'file', path: 'src/models/order.ts' });
      expect(d.nodes.map((n) => n.label)).toEqual(['src/api/server.ts', 'src/models/order.ts', 'src/models/user.ts']);
      expect(d.edges.map((e) => [e.from, e.to, e.weight, e.attrs.noImport])).toEqual([
        ['file:src/api/server.ts', 'file:src/models/order.ts', 0.5, true],
        ['file:src/models/order.ts', 'file:src/models/user.ts', 0.8, false],
      ]);
      const m = getDiagram(ctx.db, COMMIT_A, 'cochange', { kind: 'module', path: 'src/api' });
      expect(m.nodes.map((n) => n.label)).toEqual(['src/api/server.ts', 'src/models/order.ts', 'src/util/log.ts']);
      expect(m.edges).toHaveLength(2);
    });

    it('builds a package tree per lockfile with direct, transitive and dev marked', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'package_tree', { kind: 'lockfile', path: 'package-lock.json' });
      expect(d.nodes.map((n) => [n.id, n.kind])).toEqual([
        ['lockfile:package-lock.json', 'lockfile'],
        ['package:loose-envify@1.4.0', 'package'],
        ['package:react@18.2.0', 'package'],
        ['package:vitest@4.0.0', 'package'],
        ['transitive:package-lock.json', 'group'],
      ]);
      const vitest = d.nodes.find((n) => n.label === 'vitest');
      expect(vitest.attrs).toMatchObject({ version: '4.0.0', isDirect: true, isDev: true, ecosystem: 'npm' });
      expect(vitest.ref).toEqual({ kind: 'package', path: 'vitest', ecosystem: 'npm', version: '4.0.0' });
      expect(d.edges.map((e) => [e.from, e.to, e.kind])).toEqual([
        ['lockfile:package-lock.json', 'package:react@18.2.0', 'direct'],
        ['lockfile:package-lock.json', 'package:vitest@4.0.0', 'direct'],
        ['lockfile:package-lock.json', 'transitive:package-lock.json', 'transitive'],
        ['transitive:package-lock.json', 'package:loose-envify@1.4.0', 'transitive'],
      ]);
      // An excluded lockfile has no tree.
      const legacy = getDiagram(ctx.db, COMMIT_A, 'package_tree', { kind: 'lockfile', path: 'legacy/package-lock.json' });
      expect(legacy.nodes).toEqual([]);
    });

    it('builds the git graph for a bounded range, capped at GIT_GRAPH_MAX_COMMITS', () => {
      const d = getDiagram(ctx.db, COMMIT_A, 'git_graph');
      expect(d).toMatchObject({ type: 'git_graph', kind: 'git', boxes: [], nodes: [] });
      expect(d.commits.map((c) => c.sha)).toEqual([COMMIT_A, sha('4'), sha('3'), sha('2'), sha('1')]);
      expect(d.commits[0]).toMatchObject({ shortSha: COMMIT_A.slice(0, 7), subject: 'head', refs: ['main'], isMerge: false });
      expect(d.commits[1]).toMatchObject({ isMerge: true, parents: [sha('2'), sha('3')] });
      expect(d.edges).toContainEqual(expect.objectContaining({ from: sha('4'), to: sha('3'), kind: 'merge' }));
      expect(d.edges).toContainEqual(expect.objectContaining({ from: sha('4'), to: sha('2'), kind: 'parent' }));
      expect(d.completeness).toMatchObject({ shown: 5, total: 5, truncated: false, limit: DEFAULT_GIT_COMMITS });

      const capped = getDiagram(ctx.db, COMMIT_A, 'git_graph', null, { commits: 2 });
      expect(capped.commits.map((c) => c.sha)).toEqual([COMMIT_A, sha('4')]);
      expect(capped.commits[1].parents).toEqual([]); // parents outside the range are dropped
      expect(capped.completeness).toMatchObject({ shown: 2, total: 5, truncated: true, limit: 2 });

      const huge = getDiagram(ctx.db, COMMIT_A, 'git_graph', null, { commits: 1_000_000 });
      expect(huge.completeness.limit).toBe(GIT_GRAPH_MAX_COMMITS);

      // A range: commits reachable from `to` and not from `from`.
      const range = getDiagram(ctx.db, COMMIT_A, 'git_graph', { kind: 'range', from: sha('2'), to: sha('4') });
      expect(range.commits.map((c) => c.sha)).toEqual([sha('4'), sha('3')]);
      expect(range.scope).toEqual({ kind: 'range', path: null, from: sha('2'), to: sha('4') });
    });

    it('respects the Epic 15 exclusions in every type', () => {
      const all = [
        getDiagram(ctx.db, COMMIT_A, 'erd'),
        getDiagram(ctx.db, COMMIT_A, 'class', { kind: 'folder', path: '' }),
        getDiagram(ctx.db, COMMIT_A, 'infra'),
        getDiagram(ctx.db, COMMIT_A, 'import_neighbourhood', { kind: 'file', path: 'src/models/order.ts' }, { hops: 2 }),
        getDiagram(ctx.db, COMMIT_A, 'cochange', { kind: 'file', path: 'src/models/order.ts' }),
      ];
      const text = JSON.stringify(all);
      expect(text).not.toContain('legacy');
      // The excluded file itself gives an empty diagram.
      const d = getDiagram(ctx.db, COMMIT_A, 'class', { kind: 'file', path: 'legacy/old.ts' });
      expect(d.boxes).toEqual([]);
      expect(ids.Old).toBeGreaterThan(0);
    });

    it('returns an unavailable model with a reason before the stage has finished', () => {
      seedCommit(ctx.db, { commitSha: COMMIT_B, files: FILES, runStatus: 'running' });
      const d = getDiagram(ctx.db, COMMIT_B, 'erd');
      expect(d).toMatchObject({ type: 'erd', available: false, boxes: [], edges: [] });
      expect(d.reason).toMatch(/Transform/);
    });

    it('validates type and scope', () => {
      expect(() => getDiagram(ctx.db, COMMIT_A, 'sequence')).toThrow(TypeError);
      expect(() => getDiagram(ctx.db, COMMIT_A, 'class')).toThrow(TypeError); // needs a module, folder or file
      expect(() => getDiagram(ctx.db, COMMIT_A, 'import_neighbourhood', { kind: 'module', path: 'src' })).toThrow(TypeError);
      expect(() => getDiagram(ctx.db, COMMIT_A, 'class', { kind: 'module', path: 42 })).toThrow(TypeError);
    });
  });
});
