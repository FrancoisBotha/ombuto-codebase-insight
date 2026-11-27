// Extract files → Transform → metric_antipattern_finding (XLAP-009, epic 41
// §3.6 / §7, FR-207): the table matches §7, Transform writes one finding per
// production match with a fingerprint and reach, non-production paths give
// no rows, and dismissals in user_finding_dismissal are not applied.
//
// The shipped catalogue has no rules yet, so a toy catalogue is injected into
// both stages.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId, SCHEMA_VERSION, migrateInPlace, DEFAULT_DDL_PATH } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue } from '../../../src/shared/antipatterns/catalogue.js';

// Distinct content per file: one shared blob would be decided once for every path.
const LOOP = (name) => ['function work(items) {', '  for (const it of items) { toy_query(it); }', '}', `// ${name}`, ''].join('\n');

const FILES = Object.fromEntries(
  ['src/work.js', 'src/work.test.js', 'docs/example.js', 'fixtures/a.js', 'scripts/seed.js', 'vendor/lib.js'].map((p) => [p, LOOP(p)]),
);

const emptyModel = (family, languages) => ({
  family,
  version: 1,
  languages,
  ormQueries: [],
  asyncApis: [],
  blockingCalls: [],
  collectionMutators: [],
  copyIdioms: [],
  intentSignals: { comments: [], intentNames: [], valueErrorTypes: [], cleanupCalls: [], noSideEffects: [], fireAndForget: [] },
});

const TOY_RULE = {
  id: 'performance/toy-query-in-loop',
  theme: 'performance',
  category: 'performance',
  severity: 'warning',
  concept: 'Call',
  textHint: 'toy_query',
  where: [{ field: 'calleeName', op: 'eq', value: 'toy_query' }, { within: 'Loop' }],
  unless: [],
  needs: 'name',
  message: 'Runs a toy query once for every item of the loop.',
  fix: 'Fetch everything before the loop in one query.',
  replacesSmells: [],
  source: 'original',
  licence: 'original',
};

const EXPECTED_COLUMNS = [
  'id', 'commit_sha', 'path', 'start_line', 'end_line', 'rule_id', 'theme', 'category', 'language', 'severity',
  'maturity', 'confidence', 'evidence', 'entry_points_reached', 'reach', 'symbol_id', 'fingerprint', 'suppressed', 'suppression',
];

describe('metric_antipattern_finding through the pipeline (XLAP-009)', () => {
  const h = {};

  const runOnce = () => {
    const out = runPipeline({
      db: h.db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: h.grammars, antipatternCatalogue: h.catalogue }) },
        { id: 'transform', label: 'Transform', run: (ctx) => (h.result = transformCommit({ ...ctx, antipatternCatalogue: h.catalogue })) },
      ],
      post: () => {},
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.head, branch: 'main' },
      retention: false,
    });
    expect(out.status, out.error).toBe('done');
    return h.db.prepare('SELECT * FROM metric_antipattern_finding WHERE commit_sha = ? ORDER BY path, start_line').all(h.head);
  };

  beforeAll(async () => {
    h.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap009-'));
    const rulesDir = path.join(h.tmp, 'rules');
    const modelsDir = path.join(h.tmp, 'models');
    fs.mkdirSync(rulesDir);
    fs.mkdirSync(modelsDir);
    fs.writeFileSync(path.join(rulesDir, 'performance.json'), JSON.stringify({ theme: 'performance', version: 1, rules: [TOY_RULE] }));
    fs.writeFileSync(path.join(modelsDir, 'js.json'), JSON.stringify(emptyModel('js', ['javascript', 'typescript', 'tsx'])));
    const maturityPath = path.join(h.tmp, 'maturity.json');
    fs.writeFileSync(maturityPath, JSON.stringify({ version: 1, entries: [{ rule: TOY_RULE.id, language: 'javascript', maturity: 'warning' }] }));
    h.catalogue = loadAntipatternCatalogue({ rulesDir, modelsDir, maturityPath });

    h.grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'ruby'] });
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xlap009-'));
    h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xlap009-ud-'));
    const git = simpleGit(h.dir);
    await git.init();
    await git.addConfig('user.email', 'fx@example.com');
    await git.addConfig('user.name', 'fx');
    await git.addConfig('core.autocrlf', 'false');
    for (const [p, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(h.dir, p)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, p), text);
    }
    await git.raw(['add', '-f', '--', '.']);
    await git.commit('fixture');
    h.head = (await git.revparse(['HEAD'])).trim();
    h.db = openInsightDb(h.dir, { userDataPath: h.userData });
    h.findings = runOnce();
  }, 60_000);

  afterAll(() => {
    h.db?.close();
    for (const d of [h.dir, h.userData, h.tmp]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('Schema.ddl has metric_antipattern_finding with the §7 columns', () => {
    const cols = h.db.prepare("SELECT name FROM pragma_table_info('metric_antipattern_finding')").pluck().all();
    expect(cols).toEqual(EXPECTED_COLUMNS);
    const fks = h.db.prepare("SELECT \"table\", \"from\", on_delete FROM pragma_foreign_key_list('metric_antipattern_finding')").all();
    expect(fks).toEqual(
      expect.arrayContaining([
        { table: 'raw_snapshot', from: 'commit_sha', on_delete: 'CASCADE' },
        { table: 'raw_symbol', from: 'symbol_id', on_delete: 'SET NULL' },
      ]),
    );
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(46);
  });

  it('a database at the previous version migrates in place and gains the table', () => {
    const db = new Database(':memory:');
    try {
      const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');
      db.exec(ddl);
      db.exec('DROP TABLE metric_antipattern_finding');
      db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('schema_version', ?)").run(String(SCHEMA_VERSION - 1));
      expect(migrateInPlace(db, String(SCHEMA_VERSION - 1), DEFAULT_DDL_PATH)).toBe(true);
      expect(db.prepare("SELECT name FROM pragma_table_info('metric_antipattern_finding')").pluck().all()).toEqual(EXPECTED_COLUMNS);
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe(String(SCHEMA_VERSION));
    } finally {
      db.close();
    }
  });

  it('writes one finding for the production match, with rule fields, maturity, reach and fingerprint', () => {
    expect(h.findings).toHaveLength(1);
    const [f] = h.findings;
    expect(f).toMatchObject({
      path: 'src/work.js',
      start_line: 2,
      end_line: 2,
      rule_id: TOY_RULE.id,
      theme: 'performance',
      category: 'performance',
      language: 'javascript',
      severity: 'warning',
      maturity: 'warning',
      confidence: 'medium',
      entry_points_reached: 0,
      reach: 'none',
      suppressed: 0,
      suppression: null,
    });
    expect(f.fingerprint).toMatch(/^[0-9a-f]{16,}$/);
    expect(h.db.prepare('SELECT name FROM raw_symbol WHERE id = ?').get(f.symbol_id).name).toBe('work');
    expect(Array.isArray(JSON.parse(f.evidence))).toBe(true);
    // The vendored blob is never parsed, so it has no match; the other four are filtered here.
    expect(h.result.stats.antipatterns).toMatchObject({ matches: 5, findings: 1, nonProduction: 4 });
  });

  it('does not apply dismissals: a dismissed fingerprint is still written', () => {
    const [f] = h.findings;
    h.db
      .prepare(
        `INSERT INTO user_finding_dismissal (fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal)
         VALUES (?, ?, 'intended', ?, ?, ?)`,
      )
      .run(f.fingerprint, f.rule_id, f.path, Date.now(), h.head);
    const again = runOnce();
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ fingerprint: f.fingerprint, suppressed: 0, suppression: null });
  });
});
