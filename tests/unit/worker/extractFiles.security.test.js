// Extract files runs the security rule catalogue against each parsed blob
// (SECF-003, epic 29 §3 / §7): one raw_security_match row per match (blob,
// rule, lines, enclosing symbol, argument kind, sanitised and inline
// suppression flags), never source text (NFR-057). Unchanged blobs are not
// matched again on re-analysis (epic 29 §9, NFR-058). The catalogue version is
// part of the extractor version (CDIAG-001), so a rule change rebuilds.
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
import { matchFile } from '../../../src/shared/security/matcher.js';
import { loadCatalogues } from '../../../src/shared/security/catalogue.js';
import {
  EXTRACT_VERSION,
  EXTRACTOR_VERSION,
  SECURITY_CATALOGUE_VERSION,
  extractorVersion,
  storedExtractVersion,
} from '../../../src/worker/extractVersion.js';
import { extractVersionChanged } from '../../../src/worker/exclusionsRebuild.js';

const FILES = {
  'src/run.js': [
    "const cp = require('child_process');",
    'function runIt(req) {',
    '  cp.exec(req.query.cmd);',
    '  // insight-ignore: js-child-process-exec',
    '  cp.exec(req.query.other);',
    '}',
    'cp.exec(process.argv[2]);',
    '',
  ].join('\n'),
  'app/tool.py': [
    'import os',
    '',
    'def go(name):',
    '    os.system("ls " + name)',
    '',
  ].join('\n'),
  'src/safe.js': "export const x = 1;\n",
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-secmatch-'));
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

describe('extractFiles · raw_security_match (SECF-003)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;
  let matched;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
  });
  afterAll(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(repo.dir, { userDataPath });
    matched = [];
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const spyMatch = (args) => {
    matched.push(args.path);
    return matchFile(args);
  };
  const run = (headSha = repo.headSha) =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars, matchFile: spyMatch }) }],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha, branch: 'main' },
      retention: false,
    });
  const rowsOf = (sha) =>
    db
      .prepare(
        `SELECT m.id, m.rule_id, m.start_line, m.end_line, m.arg_kind, m.sanitised, m.suppressed_inline, s.name AS symbol
           FROM raw_security_match m LEFT JOIN raw_symbol s ON s.id = m.symbol_id
          WHERE m.blob_sha = ? ORDER BY m.start_line, m.rule_id`,
      )
      .all(sha);

  it('bumps EXTRACT_VERSION for raw_security_match', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(22);
  });

  it('writes one row per match with the enclosing symbol, evidence kind and inline suppression', () => {
    expect(run().status).toBe('done');
    const js = rowsOf(repo.blobs.get('src/run.js'));
    expect(js.map(({ id, ...r }) => r)).toEqual([
      { rule_id: 'js-child-process-exec', start_line: 3, end_line: 3, arg_kind: 'source', sanitised: 0, suppressed_inline: 0, symbol: 'runIt' },
      { rule_id: 'js-child-process-exec', start_line: 5, end_line: 5, arg_kind: 'source', sanitised: 0, suppressed_inline: 1, symbol: 'runIt' },
      // Top-level code has no enclosing symbol.
      { rule_id: 'js-child-process-exec', start_line: 7, end_line: 7, arg_kind: 'nonliteral', sanitised: 0, suppressed_inline: 0, symbol: null },
    ]);
    const py = rowsOf(repo.blobs.get('app/tool.py'));
    expect(py.map(({ id, ...r }) => r)).toEqual([
      { rule_id: 'py-os-system', start_line: 4, end_line: 4, arg_kind: 'interpolated', sanitised: 0, suppressed_inline: 0, symbol: 'go' },
    ]);
    expect(rowsOf(repo.blobs.get('src/safe.js'))).toEqual([]);
  });

  it('stores no source text in raw_security_match (NFR-057)', () => {
    run();
    const cols = db.prepare('PRAGMA table_info(raw_security_match)').all().map((c) => c.name);
    expect(cols).toEqual(['id', 'blob_sha', 'rule_id', 'start_line', 'end_line', 'symbol_id', 'arg_kind', 'sanitised', 'suppressed_inline']);
    const all = db.prepare('SELECT * FROM raw_security_match').all();
    expect(all.length).toBeGreaterThan(0);
    // Every text value is the blob sha, a rule id or an evidence kind: no code.
    const ruleIds = new Set(loadCatalogues().catalogues.flatMap((c) => c.rules.map((r) => r.id)));
    for (const row of all) {
      expect(ruleIds.has(row.rule_id)).toBe(true);
      for (const [k, v] of Object.entries(row)) {
        if (typeof v !== 'string' || k === 'blob_sha' || k === 'rule_id') continue;
        expect(['literal', 'nonliteral', 'interpolated', 'source']).toContain(v);
      }
    }
  });

  it('is idempotent and counts the rows in rows_written, also when the blob is reused', () => {
    const first = run();
    const total = () => db.prepare('SELECT count(*) AS n FROM raw_security_match').get().n;
    const n1 = total();
    expect(n1).toBe(4);
    const rowsFirst = db.prepare("SELECT rows_written FROM pipeline_stage WHERE stage = 'extract_files' ORDER BY run_id").all();
    const second = run();
    expect(second.status).toBe('done');
    expect(total()).toBe(n1);
    const rowsAll = db.prepare("SELECT rows_written FROM pipeline_stage WHERE stage = 'extract_files' ORDER BY run_id").all();
    expect(rowsAll.at(-1).rows_written).toBe(rowsFirst.at(-1).rows_written);
    expect(first.status).toBe('done');
  });

  it('re-analysis after changing one file re-matches only that blob (epic 29 §9)', async () => {
    run();
    expect(matched.sort()).toEqual(['app/tool.py', 'src/run.js', 'src/safe.js']);
    const pyBefore = rowsOf(repo.blobs.get('app/tool.py'));

    const rel = 'src/run.js';
    const changed = FILES[rel].replace('cp.exec(process.argv[2]);', 'cp.exec(process.argv[3]);\ncp.exec(process.env.X);');
    fs.writeFileSync(path.join(repo.dir, rel), changed);
    await repo.g.add(rel);
    await repo.g.commit('change run.js');
    const head2 = (await repo.g.revparse(['HEAD'])).trim();
    const blobs2 = await blobsOf(repo.g);
    try {
      matched = [];
      expect(run(head2).status).toBe('done');
      expect(matched).toEqual(['src/run.js']);
      expect(rowsOf(blobs2.get(rel))).toHaveLength(4);
      // The unchanged blob's rows are the very same rows (not deleted and re-inserted).
      expect(rowsOf(repo.blobs.get('app/tool.py'))).toEqual(pyBefore);
    } finally {
      await repo.g.raw(['reset', '--hard', repo.headSha]);
    }
  });
});

describe('extractor version includes the security catalogue version (CDIAG-001)', () => {
  it('EXTRACTOR_VERSION is EXTRACT_VERSION plus the catalogue version', () => {
    expect(SECURITY_CATALOGUE_VERSION).toBe(loadCatalogues().version);
    expect(EXTRACTOR_VERSION).toBe(extractorVersion(SECURITY_CATALOGUE_VERSION));
    expect(EXTRACTOR_VERSION.startsWith(`${EXTRACT_VERSION}+`)).toBe(true);
    expect(EXTRACTOR_VERSION).toContain(SECURITY_CATALOGUE_VERSION);
  });

  it('a changed rule changes the extractor version', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-rules-'));
    try {
      const { catalogues } = loadCatalogues();
      for (const c of catalogues) {
        const copy = structuredClone(c);
        if (copy.catalogue === 'python') copy.rules[0].message += ' Changed.';
        fs.writeFileSync(path.join(dir, `${copy.catalogue}.json`), JSON.stringify(copy));
      }
      const changed = loadCatalogues({ rulesDir: dir }).version;
      expect(changed).not.toBe(SECURITY_CATALOGUE_VERSION);
      expect(extractorVersion(changed)).not.toBe(EXTRACTOR_VERSION);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a database analysed with another catalogue version is rebuilt', () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    const db = openInsightDb(repoPath, { userDataPath });
    try {
      const put = (v) =>
        db.prepare("INSERT INTO schema_meta (key, value) VALUES ('extract_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(v);
      put(EXTRACTOR_VERSION);
      expect(storedExtractVersion(db)).toBe(EXTRACTOR_VERSION);
      expect(extractVersionChanged(db)).toBe(false);
      put(extractorVersion('javascript@1+python@1:000000000000'));
      expect(extractVersionChanged(db)).toBe(true);
    } finally {
      db.close();
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoPath, { recursive: true, force: true });
    }
  });
});

describe('raw_security_match migration (SECF-003)', () => {
  it('adds the table and index in place to a version-30 database', () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    try {
      let db = openInsightDb(repoPath, { userDataPath });
      db.prepare("INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 1, 'parsed')").run('c'.repeat(40));
      db.exec('DROP TABLE raw_security_match');
      db.prepare("UPDATE schema_meta SET value = '30' WHERE key = 'schema_version'").run();
      db.close();
      const file = insightDbPath(repoId(repoPath), { userDataPath });
      const check = new Database(file, { readonly: true });
      expect(check.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'raw_security_match'").get()).toBeUndefined();
      check.close();

      db = openInsightDb(repoPath, { userDataPath });
      try {
        expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(31);
        expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value).toBe(String(SCHEMA_VERSION));
        expect(db.prepare('SELECT count(*) AS n FROM raw_blob').get().n).toBe(1); // migrated, not rebuilt
        const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
        const ref = openInsightDb(fresh, { userDataPath });
        const sqlOf = (d, name) => d.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(name)?.sql;
        try {
          expect(sqlOf(db, 'raw_security_match')).toBe(sqlOf(ref, 'raw_security_match'));
          expect(sqlOf(db, 'ix_raw_security_match_blob')).toBe(sqlOf(ref, 'ix_raw_security_match_blob'));
          expect(sqlOf(db, 'raw_security_match')).toBeTruthy();
        } finally {
          ref.close();
          fs.rmSync(fresh, { recursive: true, force: true });
        }
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoPath, { recursive: true, force: true });
    }
  });
});
