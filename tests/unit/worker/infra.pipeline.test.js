// Extract files → raw_infra_node / raw_infra_link and Transform →
// metric_infra_edge (CDIAG-006, FR-111) on a fixture git repo holding a
// docker-compose file, a multi-document Kubernetes manifest, a Helm template
// that is not valid YAML, a GitHub workflow (YAML that is neither) and a JS file.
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
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';
import { EXTRACTOR_LANGUAGES } from '../../../src/worker/parse/languages/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/infra');
const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');

const COMPOSE = read('docker-compose.yml');
const K8S = read('k8s/app.yaml');
const FILES = {
  'docker-compose.yml': COMPOSE,
  'deploy/k8s/app.yaml': K8S,
  'chart/templates/deployment.yaml': read('helm/templates/deployment.yaml'),
  '.github/workflows/ci.yml': 'name: ci\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest\n',
  'src/app.js': 'export function add(a, b) {\n  return a + b;\n}\n',
};

/** Every value in the fixtures that must never reach the database (env values, Secret and ConfigMap data). */
const SECRET_VALUES = [
  'VALUE_DB_URL_7731',
  'postgres://',
  'VALUE_PG_PASSWORD_9154',
  'VALUE_CONFIG_FLAGS_4410',
  'VALUE_CONFIG_THEME_2209',
  'VkFMVUVfU0VDUkVUX0RBVEFfODgxMg==',
  'VALUE_SECRET_STRING_6620',
  'VALUE_ENV_TOKEN_5097',
];

/**
 * Tables that hold the repo's files verbatim (Extract files stores every text
 * blob for search and the Files view, FR-005). They are the file contents, not
 * anything the infrastructure extraction read or wrote, so they are the only
 * tables left out of the "no value stored" scan.
 */
const VERBATIM_CONTENT_TABLES = /^raw_(blob_content|content_fts)/;

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-infra-'));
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
  await git.commit('first');
  const head = (await git.revparse(['HEAD'])).trim();
  return { dir, head };
}

function analyse(fixture, grammars, results) {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
  const db = openInsightDb(fixture.dir, { userDataPath });
  const runAt = () =>
    runPipeline({
      db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) },
        {
          id: 'transform',
          label: 'Transform',
          run: (ctx) => {
            const r = transformCommit(ctx);
            results?.push(r);
            return r;
          },
        },
      ],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.head, branch: 'main' },
    });
  return { db, userDataPath, runAt, run: runAt() };
}

describe('Infrastructure through Extract files and Transform', () => {
  let fixture;
  let a; // grammars including yaml
  let b; // the same languages without yaml: no infrastructure extraction
  let results;

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    results = [];
    a = analyse(fixture, await loadGrammars({ languages: [...EXTRACTOR_LANGUAGES, 'yaml'] }), results);
    b = analyse(fixture, await loadGrammars({ languages: [...EXTRACTOR_LANGUAGES] }));
  });
  afterAll(() => {
    for (const x of [a, b]) {
      if (x?.db?.open) x.db.close();
      if (x) fs.rmSync(x.userDataPath, { recursive: true, force: true });
    }
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  const nodesAt = (db, p) =>
    db
      .prepare(
        `SELECT n.kind, n.name, n.namespace, n.line, n.format, n.document, n.image, n.ports
         FROM raw_tree_entry t JOIN raw_infra_node n ON n.blob_sha = t.blob_sha
         WHERE t.commit_sha = ? AND t.path = ? ORDER BY n.ordinal`,
      )
      .all(fixture.head, p);

  it('bumps EXTRACT_VERSION so existing databases are re-parsed for infrastructure', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(5); // 5 = raw_infra_node / raw_infra_link
  });

  it('runs both stages to done', () => {
    expect(a.run.status).toBe('done');
    expect(b.run.status).toBe('done');
  });

  it('writes compose services, volumes and networks with image, ports and lines', () => {
    const nodes = nodesAt(a.db, 'docker-compose.yml');
    expect(nodes.map((n) => [n.format, n.kind, n.name])).toEqual([
      ['compose', 'service', 'web'],
      ['compose', 'service', 'api'],
      ['compose', 'service', 'db'],
      ['compose', 'service', 'cache'],
      ['compose', 'volume', 'db-data'],
      ['compose', 'volume', 'uploads'],
      ['compose', 'network', 'front'],
      ['compose', 'network', 'back'],
    ]);
    const web = nodes[0];
    expect(web).toMatchObject({ image: 'nginx:1.25', ports: '["80:80","443:443"]', line: 6 });
    const links = a.db
      .prepare(
        `SELECT n.name AS node, l.kind, l.target, l.line FROM raw_infra_link l JOIN raw_infra_node n ON n.id = l.node_id
         WHERE n.name = 'api' AND n.format = 'compose' ORDER BY l.id`,
      )
      .all();
    expect(links.map((l) => [l.kind, l.target])).toEqual([
      ['volume', './api'],
      ['volume', 'uploads'],
      ['depends_on', 'db'],
      ['depends_on', 'cache'],
      ['network', 'front'],
      ['network', 'back'],
    ]);
    for (const l of links) expect(l.line).toBeGreaterThan(0);
  });

  it('writes every Kubernetes document of the multi-document manifest', () => {
    expect(nodesAt(a.db, 'deploy/k8s/app.yaml').map((n) => [n.document, n.kind, n.name, n.namespace])).toEqual([
      [0, 'configmap', 'web-config', 'shop'],
      [1, 'secret', 'db-credentials', 'shop'],
      [2, 'deployment', 'web', 'shop'],
      [3, 'statefulset', 'db', 'shop'],
      [4, 'service', 'web', 'shop'],
      [5, 'service', 'db', 'shop'],
      [6, 'ingress', 'shop-ingress', 'shop'],
    ]);
  });

  it('never stores an environment variable value or Secret / ConfigMap data in the database', () => {
    const tables = a.db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .pluck()
      .all()
      .filter((t) => !VERBATIM_CONTENT_TABLES.test(t));
    expect(tables).toContain('raw_infra_node');
    expect(tables).toContain('raw_infra_link');
    expect(tables).toContain('metric_infra_edge');
    const hits = [];
    for (const t of tables) {
      const cols = a.db.prepare(`PRAGMA table_info("${t}")`).all().map((c) => c.name);
      for (const c of cols) {
        for (const v of SECRET_VALUES) {
          const n = a.db.prepare(`SELECT count(*) FROM "${t}" WHERE instr(CAST("${c}" AS TEXT), ?) > 0`).pluck().get(v);
          if (n > 0) hits.push(`${t}.${c} holds ${v}`);
        }
      }
    }
    // The egress stage (EGRS-002) records where a URL points, sanitised before it is
    // stored: scheme, host and path stay, the credentials go. The credential marker
    // VALUE_DB_URL_7731 is still checked in every table above.
    const sanitisedDestination = 'raw_egress_literal.value holds postgres://';
    expect(hits.filter((h) => h !== sanitisedDestination)).toEqual([]);
    expect(a.db.prepare("SELECT value FROM raw_egress_literal WHERE value LIKE 'postgres://%'").pluck().all()).toEqual(['postgres://db/app']);
    // The names are kept.
    const detail = a.db.prepare("SELECT detail FROM raw_infra_node WHERE kind = 'secret'").pluck().get();
    expect(JSON.parse(detail).keys).toEqual(['password', 'username']);
  });

  it('skips the Helm template, counting it as one unparsed file, and ignores other YAML', () => {
    expect(nodesAt(a.db, 'chart/templates/deployment.yaml').map((n) => [n.kind, n.name, n.format])).toEqual([
      ['unparsed', null, 'kubernetes'],
    ]);
    expect(nodesAt(a.db, '.github/workflows/ci.yml')).toEqual([]);
    expect(results[0].stats.infra).toMatchObject({ files: 3, unparsed: 1 });
  });

  it('writes metric_infra_edge for depends_on, Service selectors and Ingress backends', () => {
    const edges = a.db
      .prepare(
        `SELECT e.kind, f.kind AS from_kind, f.name AS from_name, t.kind AS to_kind, t.name AS to_name, e.target,
                e.is_resolved, e.from_path, e.to_path
         FROM metric_infra_edge e
         JOIN raw_infra_node f ON f.id = e.from_node_id
         LEFT JOIN raw_infra_node t ON t.id = e.to_node_id
         WHERE e.commit_sha = ? ORDER BY e.edge_id`,
      )
      .all(fixture.head);
    const pick = (kind) => edges.filter((e) => e.kind === kind).map((e) => [e.from_name, e.target, e.to_kind, e.to_name, e.is_resolved]);
    expect(pick('depends_on')).toEqual([
      ['web', 'api', 'service', 'api', 1],
      ['api', 'db', 'service', 'db', 1],
      ['api', 'cache', 'service', 'cache', 1],
      ['cache', 'ghost', null, null, 0],
    ]);
    expect(pick('selector')).toEqual([
      ['web', 'app=web', 'deployment', 'web', 1],
      ['db', 'app=db', 'statefulset', 'db', 1],
    ]);
    expect(pick('backend')).toEqual([
      ['shop-ingress', 'web', 'service', 'web', 1],
      ['shop-ingress', 'admin', null, null, 0],
    ]);
    expect(pick('volume')).toEqual([
      ['api', 'uploads', 'volume', 'uploads', 1],
      ['db', 'db-data', 'volume', 'db-data', 1],
    ]);
    expect(edges.every((e) => e.from_path === 'docker-compose.yml' || e.from_path === 'deploy/k8s/app.yaml')).toBe(true);
    expect(results[0].stats.infra).toMatchObject({ unresolved: 2 });
  });

  it('leaves Size & Inventory and code metrics unchanged by YAML files', () => {
    const snapshot = (db) => ({
      blobs: db
        .prepare(
          `SELECT t.path, b.language, b.size_bytes, b.line_count, b.is_binary, b.is_generated, b.parse_status
           FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha WHERE t.commit_sha = ? ORDER BY t.path`,
        )
        .all(fixture.head),
      files: db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? ORDER BY path').all(fixture.head),
      symbols: db.prepare('SELECT blob_sha, kind, name, start_line, end_line FROM raw_symbol ORDER BY blob_sha, start_line, name').all(),
      functions: db
        .prepare(
          `SELECT s.name, m.* FROM metric_function m JOIN raw_symbol s ON s.id = m.symbol_id ORDER BY s.name`,
        )
        .all()
        .map(({ symbol_id: _id, ...rest }) => rest),
    });
    const withYaml = snapshot(a.db);
    expect(withYaml.blobs.find((r) => r.path === 'docker-compose.yml')).toMatchObject({ language: 'yaml', parse_status: 'skipped' });
    expect(withYaml).toEqual(snapshot(b.db));
    // Without the YAML grammar the infrastructure files are counted as unparsed, and nothing else changes.
    expect(b.db.prepare("SELECT count(*) FROM raw_infra_node WHERE kind <> 'unparsed'").pluck().get()).toBe(0);
  });

  it('is idempotent on re-run, reusing the stored rows', () => {
    const snapshot = () => ({
      nodes: a.db.prepare('SELECT * FROM raw_infra_node ORDER BY id').all(),
      links: a.db.prepare('SELECT * FROM raw_infra_link ORDER BY id').all(),
      edges: a.db.prepare('SELECT * FROM metric_infra_edge WHERE commit_sha = ? ORDER BY edge_id').all(fixture.head),
    });
    const before = snapshot();
    const extractRows = (r) => r.stages.find((s) => s.stage === 'extract_files').rowsWritten;
    const again = a.runAt();
    expect(again.status).toBe('done');
    expect(snapshot()).toEqual(before);
    expect(extractRows(again)).toBe(extractRows(a.run));
  });
});
