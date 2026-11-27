// XLAP-008 (epic 41 §3.6, §7, FR-207, NFR-076): Extract files runs the
// anti-pattern engine on the tree it already parsed, for every parsed blob of
// a language with a concept adapter, and writes raw_antipattern_match (rule
// id, lines, enclosing raw_symbol, evidence kinds and names as JSON, basis,
// normalised anchor hash, inline suppression flag). Unchanged blobs are not
// re-matched. No source text is stored.
//
// The shipped catalogue has no rules yet (XLAP-011…017 add them), so these
// tests inject a toy catalogue through deps.antipatternCatalogue.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId, insightDbPath, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { matchBlob } from '../../../src/shared/antipatterns/engine.js';
import { loadAntipatternCatalogue } from '../../../src/shared/antipatterns/catalogue.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const SECRET = 'SECRET_LITERAL_TEXT_42';

const FILES = {
  'src/work.js': [
    'function work(items) {',
    `  for (const it of items) { toy_query("${SECRET}", it); }`,
    '  for (const it of items) {',
    '    // insight-ignore: performance/toy-query-in-loop',
    '    toy_query(it);',
    '  }',
    '}',
    'toy_query(1);',
    '',
  ].join('\n'),
  'app/work.py': ['def work(items):', `    for it in items: toy_query("${SECRET}", it)`, '', 'toy_query(1)', ''].join('\n'),
  'lib/work.rb': ['def work(items)', `  items.each { |it| toy_query("${SECRET}", it) }`, 'end', 'toy_query(1)', ''].join('\n'),
  'src/clean.js': 'export const x = 1;\n',
  'README.md': `# toy_query in a loop\n\n${SECRET}\n`,
};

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

async function blobsOf(g) {
  const lsTree = await g.raw(['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = new Map();
  for (const rec of lsTree.split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return blobs;
}

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-apmatch-'));
  const g = simpleGit(dir);
  await g.init();
  await g.addConfig('user.email', 'test@example.com');
  await g.addConfig('user.name', 'Test');
  await g.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  await g.raw(['add', '-f', '--', '.']);
  await g.commit('fixture');
  return { dir, g, headSha: (await g.revparse(['HEAD'])).trim(), blobs: await blobsOf(g) };
}

let tmp;
let catalogue;
let repo;
let grammars;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'xlap008-'));
  const rulesDir = path.join(tmp, 'rules');
  const modelsDir = path.join(tmp, 'models');
  fs.mkdirSync(rulesDir);
  fs.mkdirSync(modelsDir);
  fs.writeFileSync(path.join(rulesDir, 'performance.json'), JSON.stringify({ theme: 'performance', version: 1, rules: [TOY_RULE] }));
  fs.writeFileSync(path.join(modelsDir, 'js.json'), JSON.stringify(emptyModel('js', ['javascript', 'typescript', 'tsx'])));
  fs.writeFileSync(path.join(modelsDir, 'python.json'), JSON.stringify(emptyModel('python', ['python'])));
  fs.writeFileSync(path.join(modelsDir, 'ruby.json'), JSON.stringify(emptyModel('ruby', ['ruby'])));
  const maturityPath = path.join(tmp, 'maturity.json');
  fs.writeFileSync(maturityPath, JSON.stringify({ version: 1, entries: [] }));
  catalogue = loadAntipatternCatalogue({ rulesDir, modelsDir, maturityPath });
  repo = await makeRepo();
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'ruby'] });
});

afterAll(() => {
  fs.rmSync(repo.dir, { recursive: true, force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('raw_antipattern_match schema (epic 41 §7)', () => {
  let userDataPath;
  let repoPath;
  let db;
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    db = openInsightDb(repoPath, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoPath, { recursive: true, force: true });
  });

  it('is keyed by blob, with a nullable enclosing symbol, evidence, basis, anchor and suppression flag', () => {
    const cols = db.prepare('PRAGMA table_info(raw_antipattern_match)').all();
    expect(cols.map((c) => c.name)).toEqual([
      'id',
      'blob_sha',
      'rule_id',
      'start_line',
      'end_line',
      'symbol_id',
      'evidence',
      'basis',
      'anchor',
      'suppressed_inline',
    ]);
    const c = Object.fromEntries(cols.map((x) => [x.name, x]));
    expect(c.symbol_id.notnull).toBe(0);
    for (const n of ['blob_sha', 'rule_id', 'start_line', 'end_line', 'evidence', 'basis', 'anchor', 'suppressed_inline']) {
      expect(c[n].notnull, n).toBe(1);
    }
    const fks = db.prepare('PRAGMA foreign_key_list(raw_antipattern_match)').all();
    expect(Object.fromEntries(fks.map((f) => [f.from, f.table]))).toEqual({ blob_sha: 'raw_blob', symbol_id: 'raw_symbol' });
    expect(fks.find((f) => f.from === 'blob_sha').on_delete).toBe('CASCADE');
    expect(fks.find((f) => f.from === 'symbol_id').on_delete).toBe('SET NULL');
    expect(db.prepare('PRAGMA index_info(ix_raw_antipattern_match_blob)').all().map((i) => i.name)).toEqual(['blob_sha']);
  });

  it('accepts only resolved | name as basis', () => {
    db.prepare("INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 1, 'parsed')").run('a'.repeat(40));
    const ins = db.prepare(
      "INSERT INTO raw_antipattern_match (blob_sha, rule_id, start_line, end_line, evidence, basis, anchor) VALUES (?, 'r/x', 1, 1, '[]', ?, 'h')",
    );
    expect(() => ins.run('a'.repeat(40), 'resolved')).not.toThrow();
    expect(() => ins.run('a'.repeat(40), 'name')).not.toThrow();
    expect(() => ins.run('a'.repeat(40), 'guess')).toThrow();
  });

  it('is added in place to a version-44 database (migrations match Schema.ddl)', () => {
    db.prepare("INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 1, 'parsed')").run('c'.repeat(40));
    const reference = db.prepare("SELECT sql FROM sqlite_schema WHERE name IN ('raw_antipattern_match', 'ix_raw_antipattern_match_blob') ORDER BY name").pluck().all();
    db.exec('DROP TABLE raw_antipattern_match');
    db.prepare("UPDATE schema_meta SET value = '44' WHERE key = 'schema_version'").run();
    db.close();
    const file = insightDbPath(repoId(repoPath), { userDataPath });
    const check = new Database(file, { readonly: true });
    expect(check.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'raw_antipattern_match'").get()).toBeUndefined();
    check.close();

    db = openInsightDb(repoPath, { userDataPath });
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(45);
    expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value).toBe(String(SCHEMA_VERSION));
    expect(db.prepare('SELECT count(*) AS n FROM raw_blob').get().n).toBe(1); // migrated, not rebuilt
    const migrated = db.prepare("SELECT sql FROM sqlite_schema WHERE name IN ('raw_antipattern_match', 'ix_raw_antipattern_match_blob') ORDER BY name").pluck().all();
    expect(migrated).toEqual(reference);
    expect(reference).toHaveLength(2);
  });
});

describe('extractFiles · raw_antipattern_match (XLAP-008)', () => {
  let userDataPath;
  let db;
  let matched;
  let parses;

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(repo.dir, { userDataPath });
    matched = [];
    parses = 0;
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  // Counts every parse, so a second parse of a blob for the engine shows up.
  const countingGrammars = () => ({
    get: (language) => grammars.get(language),
    parse: (language, text) => {
      parses++;
      return grammars.parse(language, text);
    },
  });
  const spyMatch = (args) => {
    expect(args.tree?.rootNode).toBeTruthy(); // the live tree Extract files parsed
    matched.push({ path: args.path, language: args.language });
    return matchBlob(args);
  };
  const run = (headSha = repo.headSha) =>
    runPipeline({
      db,
      stages: [
        {
          id: 'extract_files',
          label: 'Extract files',
          run: (ctx) =>
            runExtractFiles(ctx, {
              grammars: countingGrammars(),
              antipatternCatalogue: catalogue,
              matchAntipatterns: spyMatch,
              matchFile: () => [], // keep the security matcher's own parses out of the count
            }),
        },
      ],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha, branch: 'main' },
      retention: false,
    });
  const rowsOf = (sha) =>
    db
      .prepare(
        `SELECT m.id, m.rule_id, m.start_line, m.end_line, m.evidence, m.basis, m.anchor, m.suppressed_inline, s.name AS symbol
           FROM raw_antipattern_match m LEFT JOIN raw_symbol s ON s.id = m.symbol_id
          WHERE m.blob_sha = ? ORDER BY m.start_line, m.rule_id`,
      )
      .all(sha);

  it('bumps EXTRACT_VERSION for raw_antipattern_match', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(34);
  });

  it('runs the engine on the tree already parsed, once per blob of a supported language', () => {
    expect(run().status).toBe('done');
    expect(matched.map((m) => m.path).sort()).toEqual(['app/work.py', 'lib/work.rb', 'src/clean.js', 'src/work.js']);
    expect(Object.fromEntries(matched.map((m) => [m.path, m.language]))).toMatchObject({
      'app/work.py': 'python',
      'lib/work.rb': 'ruby',
      'src/work.js': 'javascript',
    });
    // One parse per source blob: the engine reuses the tree.
    expect(parses).toBe(4);
  });

  it('writes one row per match with the enclosing symbol, evidence, basis, anchor and inline suppression', () => {
    expect(run().status).toBe('done');
    const js = rowsOf(repo.blobs.get('src/work.js'));
    expect(js.map(({ id, evidence, anchor, ...r }) => r)).toEqual([
      { rule_id: 'performance/toy-query-in-loop', start_line: 2, end_line: 2, basis: 'name', suppressed_inline: 0, symbol: 'work' },
      { rule_id: 'performance/toy-query-in-loop', start_line: 5, end_line: 5, basis: 'name', suppressed_inline: 1, symbol: 'work' },
    ]);
    const ev = JSON.parse(js[0].evidence);
    expect(ev.map((e) => e.kind)).toEqual(['Call', 'Loop']);
    expect(ev[0]).toMatchObject({ kind: 'Call', calleeName: 'toy_query' });
    expect(js[0].anchor).toMatch(/^[0-9a-z]+$/);
    for (const p of ['app/work.py', 'lib/work.rb']) {
      const rows = rowsOf(repo.blobs.get(p));
      expect(rows.map((r) => [r.rule_id, r.start_line, r.symbol]), p).toEqual([['performance/toy-query-in-loop', 2, 'work']]);
    }
    expect(rowsOf(repo.blobs.get('src/clean.js'))).toEqual([]);
    expect(rowsOf(repo.blobs.get('README.md'))).toEqual([]);
  });

  it('stores no source text in raw_antipattern_match (NFR-076)', () => {
    run();
    const all = db.prepare('SELECT * FROM raw_antipattern_match').all();
    expect(all.length).toBe(4);
    for (const row of all) {
      for (const v of Object.values(row)) {
        if (typeof v !== 'string') continue;
        expect(v).not.toContain(SECRET);
        expect(v).not.toContain('items)');
        expect(v).not.toContain('(it)');
      }
      expect(row.anchor).toMatch(/^[0-9a-z]+$/);
      // Evidence is kinds and names only: every value is a plain name, flag or list of names.
      for (const e of JSON.parse(row.evidence)) {
        for (const [k, v] of Object.entries(e)) {
          if (typeof v === 'boolean') continue;
          const names = Array.isArray(v) ? v : [v];
          for (const n of names) expect(String(n), k).toMatch(/^[A-Za-z_$][\w$.:-]*$/);
        }
      }
    }
  });

  it('is idempotent and counts the rows in rows_written, also when the blob is reused', () => {
    expect(run().status).toBe('done');
    const total = () => db.prepare('SELECT count(*) AS n FROM raw_antipattern_match').get().n;
    const n1 = total();
    expect(n1).toBe(4);
    const written = () => db.prepare("SELECT rows_written FROM pipeline_stage WHERE stage = 'extract_files' ORDER BY run_id").pluck().all();
    const first = written().at(-1);
    matched = [];
    expect(run().status).toBe('done');
    expect(matched).toEqual([]); // nothing re-matched
    expect(total()).toBe(n1);
    expect(written().at(-1)).toBe(first);
  });

  it('re-analysis after changing one file re-matches only that blob', async () => {
    run();
    const pyBefore = rowsOf(repo.blobs.get('app/work.py'));
    const rel = 'src/work.js';
    fs.writeFileSync(path.join(repo.dir, rel), `${FILES[rel]}for (const y of [1]) toy_query(y);\n`);
    await repo.g.add(rel);
    await repo.g.commit('change work.js');
    const head2 = (await repo.g.revparse(['HEAD'])).trim();
    const blobs2 = await blobsOf(repo.g);
    try {
      matched = [];
      expect(run(head2).status).toBe('done');
      expect(matched.map((m) => m.path)).toEqual(['src/work.js']);
      const rows = rowsOf(blobs2.get(rel));
      expect(rows).toHaveLength(3);
      expect(rows.at(-1).symbol).toBeNull(); // top-level code has no enclosing symbol
      // The unchanged blob's rows are the very same rows (not deleted and re-inserted).
      expect(rowsOf(repo.blobs.get('app/work.py'))).toEqual(pyBefore);
    } finally {
      await repo.g.raw(['reset', '--hard', repo.headSha]);
    }
  });

  it('a blob the engine throws on gets no matches and does not stop the stage', () => {
    const res = runPipeline({
      db,
      stages: [
        {
          id: 'extract_files',
          label: 'Extract files',
          run: (ctx) =>
            runExtractFiles(ctx, {
              grammars,
              antipatternCatalogue: catalogue,
              matchAntipatterns: () => {
                throw new Error('boom');
              },
            }),
        },
      ],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
      retention: false,
    });
    expect(res.status).toBe('done');
    expect(db.prepare('SELECT count(*) AS n FROM raw_antipattern_match').get().n).toBe(0);
    expect(db.prepare("SELECT parse_status FROM raw_blob WHERE blob_sha = ?").get(repo.blobs.get('src/work.js')).parse_status).toBe('parsed');
  });
});
