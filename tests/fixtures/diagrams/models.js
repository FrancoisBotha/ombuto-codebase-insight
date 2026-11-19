// Diagram model fixtures for the Mermaid / PlantUML golden tests (CDIAG-008).
// One model per computed diagram type, in the CDIAG-007 shape
// (src/shared/diagrams/diagramModel.js), plus a hostile-names variant whose
// names, types and labels try to inject markup and diagram syntax.
import { emptyDiagram } from '../../../src/shared/diagrams/diagramModel.js';

const SHA = 'c0ffee1234567890c0ffee1234567890c0ffee12';

const row = (id, label, kind, extra = {}) => ({
  id,
  label,
  kind,
  type: extra.type ?? null,
  visibility: extra.visibility ?? null,
  flags: extra.flags ?? [],
  source: extra.source ?? null,
});

const edge = (e) => ({
  id: e.id,
  from: e.from,
  to: e.to,
  kind: e.kind,
  label: e.label ?? null,
  fromRow: e.fromRow ?? null,
  toRow: e.toRow ?? null,
  weight: e.weight ?? null,
  source: e.source ?? null,
  attrs: e.attrs ?? {},
});

const node = (id, label, kind, attrs = {}, size = 1) => ({ id, label, kind, source: null, ref: null, size, attrs });

const diagram = (type, scope, fields) => ({ ...emptyDiagram(type, SHA, scope), ...fields });

const completeness = (shown, notes = []) => ({
  shown,
  total: shown,
  limit: 150,
  truncated: false,
  edgesShown: 0,
  edgesTotal: 0,
  notes,
});

// --- box diagrams -------------------------------------------------------------------

export const erdModel = () =>
  diagram('erd', { kind: 'repo', path: null }, {
    title: 'Database schema',
    source: '2 .sql files',
    boxes: [
      {
        id: 'table:orders',
        label: 'orders',
        kind: 'table',
        stereotype: null,
        source: { path: 'db/002_orders.sql', line: 1 },
        size: 4,
        rows: [
          row('table:orders.id', 'id', 'column', { type: 'INTEGER', flags: ['pk', 'not_null'] }),
          row('table:orders.user_id', 'user_id', 'column', { type: 'INTEGER', flags: ['fk', 'not_null'] }),
          row('table:orders.total', 'total', 'column', { type: 'NUMERIC(10,2)' }),
          row('table:orders.created at', 'created at', 'column', { type: null }),
        ],
      },
      {
        id: 'table:users',
        label: 'users',
        kind: 'table',
        stereotype: null,
        source: { path: 'db/001_users.sql', line: 1 },
        size: 2,
        rows: [
          row('table:users.id', 'id', 'column', { type: 'INTEGER', flags: ['pk', 'not_null'] }),
          row('table:users.email', 'email', 'column', { type: 'VARCHAR(255)', flags: ['unique', 'not_null'] }),
        ],
      },
      {
        id: 'table:audit',
        label: 'audit',
        kind: 'table',
        stereotype: null,
        source: { path: 'db/003_audit.sql', line: 1 },
        size: 0,
        rows: [],
      },
    ],
    edges: [
      edge({
        id: 'rel:1',
        from: 'table:orders',
        to: 'table:users',
        kind: 'foreign_key',
        label: 'fk_orders_user',
        fromRow: 'table:orders.user_id',
        toRow: 'table:users.id',
        attrs: { fromColumns: ['user_id'], toColumns: ['id'] },
      }),
      edge({
        id: 'rel:2',
        from: 'table:orders',
        to: 'table:orders',
        kind: 'foreign_key',
        label: null,
        attrs: { fromColumns: ['parent_id'], toColumns: ['id'] },
      }),
    ],
    completeness: completeness(3, [{ key: 'statements_unparsed', count: 2, label: '2 statements not parsed' }]),
  });

export const classModel = () =>
  diagram('class', { kind: 'module', path: 'src/models' }, {
    title: 'Classes in src/models',
    source: 'src/models',
    boxes: [
      {
        id: 'type:src/models/animal.ts#Animal',
        label: 'Animal',
        kind: 'class',
        stereotype: null,
        source: { path: 'src/models/animal.ts', line: 3 },
        size: 3,
        rows: [
          row('a.name', 'name', 'field', { type: 'string', visibility: 'public' }),
          row('a.age', 'age', 'property', { type: 'number', visibility: 'protected' }),
          row('a.speak', 'speak', 'method', { type: 'Promise<void>', visibility: 'public' }),
        ],
      },
      {
        id: 'type:src/models/dog.ts#Dog',
        label: 'Dog',
        kind: 'class',
        stereotype: null,
        source: { path: 'src/models/dog.ts', line: 5 },
        size: 2,
        rows: [
          row('d.owner', 'owner', 'field', { type: 'Owner', visibility: 'private' }),
          row('d.bark', 'bark', 'method', { visibility: null }),
        ],
      },
      {
        id: 'type:src/models/owner.ts#Owner',
        label: 'Owner',
        kind: 'struct',
        stereotype: 'struct',
        source: { path: 'src/models/owner.ts', line: 1 },
        size: 1,
        rows: [row('o.pets', 'pets', 'field', { type: 'Map<string, Dog[]>', visibility: 'package' })],
      },
      {
        id: 'type:src/models/pet.ts#Pet',
        label: 'Pet',
        kind: 'interface',
        stereotype: 'interface',
        source: { path: 'src/models/pet.ts', line: 1 },
        size: 0,
        rows: [],
      },
      {
        id: 'type:src/models/size.ts#Size',
        label: 'Size',
        kind: 'enum',
        stereotype: 'enum',
        source: { path: 'src/models/size.ts', line: 1 },
        size: 0,
        rows: [],
      },
    ],
    edges: [
      edge({ id: 'association:dog->owner', from: 'type:src/models/dog.ts#Dog', to: 'type:src/models/owner.ts#Owner', kind: 'association', weight: 1 }),
      edge({ id: 'extends:dog->animal', from: 'type:src/models/dog.ts#Dog', to: 'type:src/models/animal.ts#Animal', kind: 'extends', weight: 1 }),
      edge({ id: 'implements:dog->pet', from: 'type:src/models/dog.ts#Dog', to: 'type:src/models/pet.ts#Pet', kind: 'implements', weight: 1 }),
    ],
    completeness: completeness(5, [{ key: 'type_refs_unresolved', count: 4, label: '4 type references unresolved' }]),
  });

export const infraModel = () =>
  diagram('infra', { kind: 'repo', path: null }, {
    title: 'Infrastructure',
    source: 'docker-compose.yml',
    boxes: [
      {
        id: 'infra:docker-compose.yml#0',
        label: 'web',
        kind: 'service',
        stereotype: 'service',
        source: { path: 'docker-compose.yml', line: 2 },
        size: 2,
        rows: [row('w.0', 'nginx:1.27', 'image'), row('w.1', '8080:80', 'port')],
      },
      {
        id: 'infra:docker-compose.yml#1',
        label: 'db',
        kind: 'service',
        stereotype: 'service',
        source: { path: 'docker-compose.yml', line: 8 },
        size: 2,
        rows: [row('d.0', 'postgres:16', 'image'), row('d.1', 'POSTGRES_PASSWORD', 'env')],
      },
      {
        id: 'infra:docker-compose.yml#2',
        label: 'pgdata',
        kind: 'volume',
        stereotype: 'volume',
        source: { path: 'docker-compose.yml', line: 14 },
        size: 0,
        rows: [],
      },
    ],
    edges: [
      edge({ id: 'edge:1', from: 'infra:docker-compose.yml#0', to: 'infra:docker-compose.yml#1', kind: 'depends_on', label: 'db' }),
      edge({ id: 'edge:2', from: 'infra:docker-compose.yml#1', to: 'infra:docker-compose.yml#2', kind: 'volume', label: 'pgdata' }),
    ],
    completeness: completeness(3),
  });

// --- graph diagrams -----------------------------------------------------------------

export const moduleGraphModel = () =>
  diagram('module_graph', { kind: 'repo', path: null }, {
    title: 'Module graph',
    source: 'Module structure',
    nodes: [
      node('module:src/a', 'src/a', 'module', { inCycle: true, cycleId: 1 }, 120),
      node('module:src/b', 'src/b', 'module', { inCycle: true, cycleId: 1 }, 80),
      node('module:src/c', 'src/c', 'module', { inCycle: false, cycleId: null }, 40),
    ],
    edges: [
      edge({ id: 'imports:module:src/a->module:src/b', from: 'module:src/a', to: 'module:src/b', kind: 'imports', weight: 3, attrs: { inCycle: true } }),
      edge({ id: 'imports:module:src/b->module:src/a', from: 'module:src/b', to: 'module:src/a', kind: 'imports', weight: 1, attrs: { inCycle: true } }),
      edge({ id: 'imports:module:src/b->module:src/c', from: 'module:src/b', to: 'module:src/c', kind: 'imports', weight: 2, attrs: { inCycle: false } }),
    ],
    completeness: completeness(3, [{ key: 'imports_unresolved', count: 1, label: '1 import unresolved' }]),
  });

export const importNeighbourhoodModel = () =>
  diagram('import_neighbourhood', { kind: 'file', path: 'src/app.js' }, {
    title: 'Imports of src/app.js',
    source: 'src/app.js',
    nodes: [
      node('file:src/app.js', 'src/app.js', 'file', { hop: 0, isFocus: true }),
      node('file:src/main.js', 'src/main.js', 'file', { hop: 1, isFocus: false }),
      node('file:src/util.js', 'src/util.js', 'file', { hop: 1, isFocus: false }),
    ],
    edges: [
      edge({ id: 'imports:file:src/app.js->file:src/util.js', from: 'file:src/app.js', to: 'file:src/util.js', kind: 'imports', weight: 1 }),
      edge({ id: 'imports:file:src/main.js->file:src/app.js', from: 'file:src/main.js', to: 'file:src/app.js', kind: 'imports', weight: 2 }),
    ],
    completeness: completeness(3),
  });

export const cochangeModel = () =>
  diagram('cochange', { kind: 'file', path: 'src/app.js' }, {
    title: 'Changes together with src/app.js',
    source: 'src/app.js',
    nodes: [
      node('file:src/app.js', 'src/app.js', 'file', { isFocus: true }),
      node('file:src/style.css', 'src/style.css', 'file', { isFocus: false }),
      node('file:src/util.js', 'src/util.js', 'file', { isFocus: false }),
    ],
    edges: [
      edge({
        id: 'cochange:file:src/app.js->file:src/style.css',
        from: 'file:src/app.js',
        to: 'file:src/style.css',
        kind: 'cochange',
        weight: 0.8,
        attrs: { coCommits: 8, support: 10, confidence: 0.8, noImport: true },
      }),
      edge({
        id: 'cochange:file:src/app.js->file:src/util.js',
        from: 'file:src/app.js',
        to: 'file:src/util.js',
        kind: 'cochange',
        weight: 0.4567,
        attrs: { coCommits: 4, support: 10, confidence: 0.4567, noImport: false },
      }),
    ],
    completeness: completeness(3),
  });

export const packageTreeModel = () =>
  diagram('package_tree', { kind: 'lockfile', path: 'package-lock.json' }, {
    title: 'Packages in package-lock.json',
    source: 'package-lock.json',
    nodes: [
      node('lockfile:package-lock.json', 'package-lock.json', 'lockfile', {}, 3),
      node('package:@scope/left-pad@1.3.0', '@scope/left-pad', 'package', { version: '1.3.0', isDirect: true, isDev: false }),
      node('package:vitest@4.1.0', 'vitest', 'package', { version: '4.1.0', isDirect: true, isDev: true }),
      node('package:tinyspy@3.0.0', 'tinyspy', 'package', { version: '3.0.0', isDirect: false, isDev: true }),
      node('transitive:package-lock.json', 'Transitive dependencies', 'group', {}, 2),
    ],
    edges: [
      edge({ id: 'direct:package:@scope/left-pad@1.3.0', from: 'lockfile:package-lock.json', to: 'package:@scope/left-pad@1.3.0', kind: 'direct' }),
      edge({ id: 'direct:package:vitest@4.1.0', from: 'lockfile:package-lock.json', to: 'package:vitest@4.1.0', kind: 'direct' }),
      edge({ id: 'transitive:transitive:package-lock.json', from: 'lockfile:package-lock.json', to: 'transitive:package-lock.json', kind: 'transitive' }),
      edge({ id: 'transitive:package:tinyspy@3.0.0', from: 'transitive:package-lock.json', to: 'package:tinyspy@3.0.0', kind: 'transitive' }),
    ],
    completeness: completeness(5),
  });

// --- git graph ----------------------------------------------------------------------

const commit = (sha, parents, extra = {}) => ({
  id: sha,
  sha,
  shortSha: sha.slice(0, 7),
  parents,
  subject: extra.subject ?? `commit ${sha.slice(0, 4)}`,
  authorName: 'Ada',
  committedAt: extra.committedAt ?? 0,
  isMerge: parents.length > 1,
  refs: extra.refs ?? [],
});

// History (oldest first): a; b on main; f1, f2 on a feature branched at a;
// m merges f2 into b; c follows m; h is a hotfix branched at b, never merged.
// Newest first, topologically: c, h, m, f2, f1, b, a.
const A = 'aaaaaaa0000000000000000000000000000000a1';
const B = 'bbbbbbb0000000000000000000000000000000b2';
const F1 = 'f1f1f1f0000000000000000000000000000000f1';
const F2 = 'f2f2f2f0000000000000000000000000000000f2';
const M = 'eeeeeee0000000000000000000000000000000e3';
const C = 'ccccccc0000000000000000000000000000000c4';
const H = 'ddddddd0000000000000000000000000000000d5';

export const gitGraphModel = () => {
  const commits = [
    commit(C, [M], { refs: ['main'] }),
    commit(H, [B]),
    commit(M, [B, F2]),
    commit(F2, [F1]),
    commit(F1, [A]),
    commit(B, [A]),
    commit(A, []),
  ];
  const edges = [];
  for (const c of commits) c.parents.forEach((p, i) => edges.push(edge({ id: `${c.sha}->${p}`, from: c.sha, to: p, kind: i === 0 ? 'parent' : 'merge' })));
  edges.sort((x, y) => (x.from < y.from ? -1 : x.from > y.from ? 1 : x.to < y.to ? -1 : 1));
  return diagram('git_graph', { kind: 'range', path: null }, {
    title: 'Git graph',
    source: 'main',
    commits,
    edges,
    completeness: { ...completeness(7), limit: 200 },
  });
};

/** Every type, in DIAGRAM_TYPES order. */
export const MODELS = {
  erd: erdModel,
  class: classModel,
  infra: infraModel,
  module_graph: moduleGraphModel,
  import_neighbourhood: importNeighbourhoodModel,
  cochange: cochangeModel,
  package_tree: packageTreeModel,
  git_graph: gitGraphModel,
};

// --- hostile names ------------------------------------------------------------------

/** Strings that try to break out of a label in Mermaid, PlantUML, HTML or SVG. */
export const HOSTILE = [
  '"]; click n1 "javascript:alert(1)"; %%',
  '<script>alert("x")</script><img src=x onerror=alert(1)>',
  'a\nflowchart LR\n  evil --> pwned',
  'x\r\n@enduml\n!include /etc/passwd\n@startuml',
  '} class Evil { +hack()',
  '%%{init: {"securityLevel": "loose"}}%%',
  "it's a 'quote' and a `tick` and \\n escape",
  '#quot; &amp; &#34; <U+0022> ~~wave~~ **bold** //italic// __under__ --strike-- ""mono""',
  '[[http://evil.example/x]] |pipe| <<stereo>> ::: ;; $var %date()',
  'end',
  '\u202Eevil\u200B\u0000\u2028done',
  '-- .. == __ //',
];

export const hostileErdModel = () =>
  diagram('erd', { kind: 'repo', path: null }, {
    title: HOSTILE[0],
    source: HOSTILE[2],
    reason: null,
    boxes: HOSTILE.map((h, i) => ({
      id: `table:${h}`,
      label: h,
      kind: 'table',
      stereotype: null,
      source: null,
      size: 1,
      rows: [
        row(`table:${h}.${i}`, h, 'column', { type: HOSTILE[(i + 1) % HOSTILE.length], flags: ['pk', 'fk', 'unique', 'not_null'] }),
        row(`table:${h}.pk`, 'PK', 'column', { type: 'PK' }),
      ],
    })),
    edges: HOSTILE.map((h, i) =>
      edge({ id: `rel:${i}`, from: `table:${h}`, to: `table:${HOSTILE[(i + 1) % HOSTILE.length]}`, kind: 'foreign_key', label: HOSTILE[(i + 3) % HOSTILE.length] }),
    ),
    completeness: completeness(HOSTILE.length, [{ key: 'x', count: 1, label: HOSTILE[4] }]),
  });

export const hostileClassModel = () =>
  diagram('class', { kind: 'file', path: HOSTILE[1] }, {
    title: HOSTILE[4],
    source: HOSTILE[1],
    boxes: HOSTILE.map((h, i) => ({
      id: `type:${h}`,
      label: h,
      kind: ['class', 'interface', 'struct', 'enum', 'type', HOSTILE[5]][i % 6],
      stereotype: i % 6 === 0 ? null : HOSTILE[(i + 2) % HOSTILE.length],
      source: null,
      size: 2,
      rows: [
        row(`type:${h}.f`, h, 'field', { type: HOSTILE[(i + 5) % HOSTILE.length], visibility: ['public', 'private', 'protected', 'package', null, HOSTILE[1]][i % 6] }),
        row(`type:${h}.m`, HOSTILE[(i + 7) % HOSTILE.length], 'method', { type: h, visibility: 'public' }),
      ],
    })),
    edges: HOSTILE.map((h, i) =>
      edge({ id: `e:${i}`, from: `type:${h}`, to: `type:${HOSTILE[(i + 1) % HOSTILE.length]}`, kind: ['extends', 'implements', 'association', HOSTILE[3]][i % 4] }),
    ),
    completeness: completeness(HOSTILE.length),
  });

export const hostileInfraModel = () =>
  diagram('infra', { kind: 'repo', path: null }, {
    title: HOSTILE[3],
    source: HOSTILE[3],
    boxes: HOSTILE.map((h, i) => ({
      id: `infra:${h}`,
      label: h,
      kind: i % 2 === 0 ? 'service' : HOSTILE[(i + 1) % HOSTILE.length],
      stereotype: HOSTILE[(i + 1) % HOSTILE.length],
      source: null,
      size: 1,
      rows: [row(`infra:${h}.0`, h, 'image')],
    })),
    edges: HOSTILE.map((h, i) =>
      edge({ id: `edge:${i}`, from: `infra:${h}`, to: `infra:${HOSTILE[(i + 2) % HOSTILE.length]}`, kind: i % 2 ? 'depends_on' : HOSTILE[2], label: HOSTILE[(i + 4) % HOSTILE.length] }),
    ),
    completeness: completeness(HOSTILE.length),
  });

export const hostileModuleGraphModel = () =>
  diagram('module_graph', { kind: 'repo', path: null }, {
    title: HOSTILE[5],
    source: HOSTILE[5],
    nodes: HOSTILE.map((h, i) => node(`module:${h}`, h, i % 3 === 0 ? HOSTILE[6] : 'module', { inCycle: i % 2 === 0 })),
    edges: HOSTILE.map((h, i) =>
      edge({ id: `imports:${i}`, from: `module:${h}`, to: `module:${HOSTILE[(i + 1) % HOSTILE.length]}`, kind: 'imports', weight: i % 2 ? HOSTILE[0] : i, attrs: { inCycle: true } }),
    ),
    completeness: completeness(HOSTILE.length),
  });

export const hostilePackageTreeModel = () =>
  diagram('package_tree', { kind: 'lockfile', path: HOSTILE[8] }, {
    title: HOSTILE[8],
    source: HOSTILE[8],
    nodes: [
      node('lockfile:x', HOSTILE[8], 'lockfile', {}, 3),
      ...HOSTILE.map((h, i) => node(`package:${h}`, h, 'package', { version: HOSTILE[(i + 1) % HOSTILE.length], isDirect: true, isDev: i % 2 === 0 })),
    ],
    edges: HOSTILE.map((h) => edge({ id: `direct:${h}`, from: 'lockfile:x', to: `package:${h}`, kind: 'direct' })),
    completeness: completeness(HOSTILE.length + 1),
  });

export const hostileGitGraphModel = () => {
  const commits = HOSTILE.map((h, i) => ({
    ...commit(`${String(i).padStart(2, '0')}${'0'.repeat(38)}`, i === HOSTILE.length - 1 ? [] : [`${String(i + 1).padStart(2, '0')}${'0'.repeat(38)}`]),
    shortSha: h,
    subject: h,
    authorName: h,
    refs: [h, HOSTILE[(i + 1) % HOSTILE.length]],
  }));
  return diagram('git_graph', { kind: 'range', path: null }, {
    title: HOSTILE[2],
    source: HOSTILE[2],
    commits,
    edges: [],
    completeness: { ...completeness(commits.length), notes: [{ key: 'truncated', count: 1, label: HOSTILE[3] }] },
  });
};

export const HOSTILE_MODELS = {
  erd: hostileErdModel,
  class: hostileClassModel,
  infra: hostileInfraModel,
  module_graph: hostileModuleGraphModel,
  package_tree: hostilePackageTreeModel,
  git_graph: hostileGitGraphModel,
};

/** An unavailable diagram (the stage has not finished). */
export const unavailableModel = () => emptyDiagram('erd', SHA, { kind: 'repo', path: null }, 'Waiting for "Transform" <to finish>\n@enduml');
