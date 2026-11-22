// Extract files → Transform → metric_security_finding (SECF-007, epic 29 §3
// Transform, FR-175, FR-177) on a small Express fixture repo: a shell sink
// reached from two HTTP routes is high confidence with the route count, the
// same sink with a literal argument is not reported, a weak hash with a
// literal algorithm is reported low, and an inline-suppressed match is kept
// as suppressed.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId, insightDbPath, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const lines = (...l) => `${l.join('\n')}\n`;

const FILES = {
  'README.md': '# fx\n',
  // Handlers in the route file, so both routes walk the call graph (epic 27 call level).
  'src/index.js': lines(
    "import express from 'express';",
    "import { run, ls } from './shell.js';",
    'const app = express();',
    'function listUsers(req, res) {',
    '  res.json(run(req.params.dir));',
    '}',
    'function showUser(req, res) {',
    '  ls();',
    '  res.json(run(req.params.id));',
    '}',
    "app.get('/users', listUsers);",
    "app.get('/users/:id', showUser);",
    'export default app;',
  ),
  'src/shell.js': lines(
    "import { exec } from 'child_process';",
    "import crypto from 'crypto';",
    'export function run(cmd) {',
    '  return exec(cmd);',
    '}',
    'export function ls() {',
    "  exec('ls -la');",
    "  return crypto.createHash('md5').update('x').digest('hex');",
    '}',
    'export function quiet(cmd) {',
    '  // insight-ignore: js-child-process-exec',
    '  return exec(cmd);',
    '}',
  ),
};

describe('metric_security_finding through the pipeline (SECF-007)', () => {
  const h = {};

  beforeAll(async () => {
    h.grammars = await loadGrammars();
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-secf007-'));
    h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-secf007-ud-'));
    const git = simpleGit(h.dir);
    await git.init();
    await git.addConfig('user.email', 'fx@example.com');
    await git.addConfig('user.name', 'fx');
    for (const [p, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(h.dir, p)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, p), text);
    }
    await git.add('.');
    await git.commit('fixture');
    h.head = (await git.revparse(['HEAD'])).trim();
    h.db = openInsightDb(h.dir, { userDataPath: h.userData });
    const out = runPipeline({
      db: h.db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: h.grammars }) },
        {
          id: 'transform',
          label: 'Transform',
          run: (ctx) => {
            h.result = transformCommit(ctx);
            return h.result;
          },
        },
      ],
      post: () => {},
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.head, branch: 'main' },
      retention: false,
    });
    expect(out.status, out.error).toBe('done');
    h.findings = h.db
      .prepare(
        `SELECT path, start_line, end_line, rule_id, language, cwe, owasp, severity, confidence, evidence,
                entry_points_reached, reach, symbol_id, suppressed, suppression
           FROM metric_security_finding WHERE commit_sha = ? ORDER BY path, start_line`,
      )
      .all(h.head);
  }, 60_000);

  afterAll(() => {
    h.db?.close();
    fs.rmSync(h.dir, { recursive: true, force: true });
    fs.rmSync(h.userData, { recursive: true, force: true });
  });

  const at = (line, rule) => h.findings.filter((f) => f.path === 'src/shell.js' && f.start_line === line && f.rule_id === rule);

  it('a sink reached from two HTTP routes is high confidence, with the route count and call reach', () => {
    const [f] = at(4, 'js-child-process-exec');
    expect(f).toMatchObject({
      end_line: 4,
      language: 'javascript',
      cwe: '["CWE-78"]',
      owasp: 'A03',
      severity: 'high',
      confidence: 'high',
      entry_points_reached: 2,
      reach: 'call',
      suppressed: 0,
      suppression: null,
    });
    expect(JSON.parse(f.evidence)).toEqual(['nonliteral', 'reach']);
    const sym = h.db.prepare('SELECT name FROM raw_symbol WHERE id = ?').get(f.symbol_id);
    expect(sym.name).toBe('run');
  });

  it('the same sink with a literal argument is not reported', () => {
    expect(at(7, 'js-child-process-exec')).toEqual([]);
  });

  it('a literal match the rule asks for (weak hash) is reported low', () => {
    const [f] = at(8, 'js-weak-hash');
    expect(f).toMatchObject({ confidence: 'low', reach: 'call', entry_points_reached: 1 });
    expect(JSON.parse(f.evidence)).toEqual(['literal']);
  });

  it('keeps the inline-suppressed match with suppressed = 1 and suppression inline', () => {
    const [f] = at(12, 'js-child-process-exec');
    expect(f).toMatchObject({ suppressed: 1, suppression: 'inline' });
  });

  it('reports security stats from Transform', () => {
    expect(h.result.stats.security).toMatchObject({ findings: h.findings.length, suppressed: 1, droppedLiteral: 0 });
  });

  it('is idempotent: a re-run of Transform leaves the same rows', () => {
    h.db.transaction(() => transformCommit({ db: h.db, commitSha: h.head }))();
    const again = h.db
      .prepare('SELECT path, start_line, rule_id, confidence, entry_points_reached FROM metric_security_finding WHERE commit_sha = ? ORDER BY path, start_line')
      .all(h.head);
    expect(again).toEqual(h.findings.map((f) => ({ path: f.path, start_line: f.start_line, rule_id: f.rule_id, confidence: f.confidence, entry_points_reached: f.entry_points_reached })));
  });
});

describe('metric_security_finding migration (SECF-007)', () => {
  it('adds the table and index in place to a version-32 database', () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    try {
      let db = openInsightDb(repoPath, { userDataPath });
      db.prepare("INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 1, 'parsed')").run('d'.repeat(40));
      db.exec('DROP TABLE metric_security_finding');
      db.prepare("UPDATE schema_meta SET value = '32' WHERE key = 'schema_version'").run();
      db.close();
      const check = new Database(insightDbPath(repoId(repoPath), { userDataPath }), { readonly: true });
      expect(check.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'metric_security_finding'").get()).toBeUndefined();
      check.close();

      db = openInsightDb(repoPath, { userDataPath });
      const ref = openInsightDb(fresh, { userDataPath });
      const sqlOf = (d, name) => d.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(name)?.sql;
      try {
        expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(33);
        expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value).toBe(String(SCHEMA_VERSION));
        expect(db.prepare('SELECT count(*) AS n FROM raw_blob').get().n).toBe(1); // migrated, not rebuilt
        expect(sqlOf(db, 'metric_security_finding')).toBeTruthy();
        expect(sqlOf(db, 'metric_security_finding')).toBe(sqlOf(ref, 'metric_security_finding'));
        expect(sqlOf(db, 'ix_metric_security_finding_commit')).toBe(sqlOf(ref, 'ix_metric_security_finding_commit'));
      } finally {
        db.close();
        ref.close();
      }
    } finally {
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoPath, { recursive: true, force: true });
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});
