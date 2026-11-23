// Read-only security findings queries (SECF-010, epic 29 §3 Queries and IPC,
// FR-176 / FR-177) over metric_security_finding, with the rule text from the
// bundled catalogue and the reaching entry points from metric_entry_point /
// metric_flow_entry_file / metric_call_edge. Seeded with hand-written metric_*
// rows shaped like SECF-007 / FLOW-003 output, so every count is known.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getSecurityStats,
  getSecurityFindings,
  getSecurityFinding,
  getFileSecurityLines,
  DEFAULT_SECURITY_LIMIT,
} from '../../../../src/main/queries/securityQueries.js';
import { loadCatalogues } from '../../../../src/shared/security/catalogue.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const RULES = new Map(loadCatalogues().catalogues.flatMap((c) => c.rules.map((r) => [r.id, r])));

const FILES = ['src/index.js', 'src/routes.js', 'src/users.js', 'src/util.js', 'app/views.py', 'src/users.test.js'].map((p) => ({
  path: p,
  content: '// x\n'.repeat(12),
}));

const HTTP = 'http_route:src/routes.js#listUsers GET /users';
const MAIN = 'main:src/index.js#<module>';
const TEST = 'test:src/users.test.js#<module>';

/** Seeds the commit, symbols, flow rows and findings; returns ids by key. */
function seedSecurity(db, commitSha = COMMIT_A) {
  seedCommit(db, { commitSha, files: FILES });
  const blob = (p) => fakeBlobSha(`${commitSha}:${p}`);
  const listUsers = seedSymbol(db, { blobSha: blob('src/routes.js'), kind: 'function', name: 'listUsers', startLine: 3, endLine: 10 });
  const findUser = seedSymbol(db, {
    blobSha: blob('src/users.js'),
    kind: 'function',
    name: 'findUser',
    qualifiedName: 'users.findUser',
    startLine: 1,
    endLine: 8,
  });

  const ep = db.prepare(
    `INSERT INTO metric_entry_point (commit_sha, entry_id, kind, rule, label, path, line, symbol_id, source, reach_files)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  ep.run(commitSha, HTTP, 'http_route', 'express', 'GET /users', 'src/routes.js', 3, listUsers, 'raw_route', 2);
  ep.run(commitSha, MAIN, 'main', 'package_json_main', 'src/index.js', 'src/index.js', 1, null, 'raw_entry_point', 3);
  ep.run(commitSha, TEST, 'test', 'test_file', 'src/users.test.js', 'src/users.test.js', 1, null, 'test', 2);
  const ef = db.prepare(
    'INSERT INTO metric_flow_entry_file (commit_sha, entry_id, path, level, strong, dominated_files) VALUES (?, ?, ?, ?, ?, 0)',
  );
  ef.run(commitSha, HTTP, 'src/routes.js', 'call', 1);
  ef.run(commitSha, HTTP, 'src/users.js', 'call', 1);
  ef.run(commitSha, MAIN, 'src/index.js', 'call', 1);
  ef.run(commitSha, MAIN, 'src/routes.js', 'call', 1);
  ef.run(commitSha, MAIN, 'src/users.js', 'call', 1);
  ef.run(commitSha, TEST, 'src/users.test.js', 'call', 1);
  ef.run(commitSha, TEST, 'src/users.js', 'call', 1);
  db.prepare(
    `INSERT INTO metric_call_edge (commit_sha, from_symbol_id, to_symbol_id, call_count, resolution, from_path, to_path, line)
     VALUES (?, ?, ?, 1, 'import', 'src/routes.js', 'src/users.js', 5)`,
  ).run(commitSha, listUsers, findUser);

  const ins = db.prepare(
    `INSERT INTO metric_security_finding (commit_sha, path, start_line, end_line, rule_id, language, cwe, owasp, severity,
       confidence, evidence, entry_points_reached, reach, symbol_id, suppressed, suppression)
     VALUES (@commitSha, @path, @start, @end, @rule, @language, @cwe, @owasp, @severity, @confidence, @evidence, @ep, @reach,
       @symbolId, @suppressed, @suppression)`,
  );
  const add = (f) => {
    const rule = RULES.get(f.rule);
    return Number(
      ins.run({
        commitSha,
        end: f.start,
        language: rule?.language ?? 'javascript',
        cwe: JSON.stringify(rule?.cwe ?? ['CWE-1']),
        owasp: rule?.owasp ?? 'A03',
        severity: rule?.severity ?? 'low',
        ep: 0,
        reach: 'none',
        symbolId: null,
        suppressed: 0,
        suppression: null,
        ...f,
        evidence: JSON.stringify(f.evidence),
      }).lastInsertRowid,
    );
  };
  return {
    listUsers,
    findUser,
    // F3 weak hash, literal, top level: low confidence, medium severity.
    weakHash: add({ path: 'src/util.js', start: 2, rule: 'js-weak-hash', confidence: 'low', evidence: ['literal'] }),
    // F1 SQL in the route handler: high (reach).
    sql: add({ path: 'src/routes.js', start: 5, end: 6, rule: 'js-sql-string', confidence: 'high', evidence: ['nonliteral', 'reach'], ep: 2, reach: 'call', symbolId: listUsers }),
    // F2 exec in a called function: high (source).
    exec: add({ path: 'src/users.js', start: 4, rule: 'js-child-process-exec', confidence: 'high', evidence: ['source', 'reach'], ep: 2, reach: 'call', symbolId: findUser }),
    // F4 suppressed critical.
    deser: add({ path: 'src/util.js', start: 7, rule: 'js-unsafe-deserialise', confidence: 'medium', evidence: ['nonliteral'], suppressed: 1, suppression: 'inline' }),
    // F5 / F6 Python, medium confidence.
    pyRandom: add({ path: 'app/views.py', start: 9, rule: 'py-insecure-random', confidence: 'medium', evidence: ['nonliteral'] }),
    pySql: add({ path: 'app/views.py', start: 3, rule: 'py-sql-string', confidence: 'medium', evidence: ['interpolated'] }),
  };
}

describe('security findings queries (SECF-010)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });

  afterEach(() => t.cleanup());

  describe('getSecurityStats', () => {
    it('counts unsuppressed findings by severity, confidence, CWE and language, plus the suppressed count', () => {
      seedSecurity(db);
      const s = getSecurityStats(db, COMMIT_A);
      expect(s).toEqual({
        commitSha: COMMIT_A,
        total: 5,
        suppressed: 1,
        bySeverity: { critical: 0, high: 3, medium: 2, low: 0 },
        byConfidence: { high: 2, medium: 2, low: 1 },
        byCwe: [
          { cwe: 'CWE-89', count: 2 },
          { cwe: 'CWE-327', count: 1 },
          { cwe: 'CWE-328', count: 1 },
          { cwe: 'CWE-330', count: 1 },
          { cwe: 'CWE-78', count: 1 },
        ],
        byLanguage: [
          { language: 'javascript', count: 3 },
          { language: 'python', count: 2 },
        ],
      });
    });

    it('answers zero counts for an unknown or unanalysed commit', () => {
      seedSecurity(db);
      expect(getSecurityStats(db, COMMIT_B)).toEqual({
        commitSha: COMMIT_B,
        total: 0,
        suppressed: 0,
        bySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
        byConfidence: { high: 0, medium: 0, low: 0 },
        byCwe: [],
        byLanguage: [],
      });
    });
  });

  describe('getSecurityFindings', () => {
    it('lists unsuppressed findings sorted by confidence then severity, then path and line', () => {
      const ids = seedSecurity(db);
      const r = getSecurityFindings(db, COMMIT_A);
      expect(r.commitSha).toBe(COMMIT_A);
      expect(r.total).toBe(5);
      expect(r.findings.map((f) => f.id)).toEqual([ids.sql, ids.exec, ids.pySql, ids.pyRandom, ids.weakHash]);
    });

    it('returns each finding with rule title, location, CWE list, OWASP, evidence and reach', () => {
      const ids = seedSecurity(db);
      const f = getSecurityFindings(db, COMMIT_A).findings.find((x) => x.id === ids.sql);
      expect(f).toEqual({
        id: ids.sql,
        ruleId: 'js-sql-string',
        title: RULES.get('js-sql-string').title,
        language: 'javascript',
        path: 'src/routes.js',
        startLine: 5,
        endLine: 6,
        cwe: RULES.get('js-sql-string').cwe,
        owasp: RULES.get('js-sql-string').owasp,
        severity: 'high',
        confidence: 'high',
        evidence: ['nonliteral', 'reach'],
        entryPointsReached: 2,
        reach: 'call',
        symbolId: ids.listUsers,
        suppressed: false,
        suppression: null,
      });
    });

    it('filters by severity, confidence, cwe, language and rule (a value or a list)', () => {
      const ids = seedSecurity(db);
      const idsOf = (o) => getSecurityFindings(db, COMMIT_A, o).findings.map((f) => f.id);
      expect(idsOf({ severity: 'high' })).toEqual([ids.sql, ids.exec, ids.pySql]);
      expect(idsOf({ confidence: ['medium', 'low'] })).toEqual([ids.pySql, ids.pyRandom, ids.weakHash]);
      expect(idsOf({ cwe: 'CWE-328' })).toEqual([ids.weakHash]);
      expect(idsOf({ cwe: ['CWE-89', 'CWE-78'] })).toEqual([ids.sql, ids.exec, ids.pySql]);
      expect(idsOf({ language: 'python' })).toEqual([ids.pySql, ids.pyRandom]);
      expect(idsOf({ rule: 'py-sql-string' })).toEqual([ids.pySql]);
      expect(idsOf({ severity: 'high', language: 'javascript' })).toEqual([ids.sql, ids.exec]);
      expect(getSecurityFindings(db, COMMIT_A, { severity: 'high' }).total).toBe(3);
    });

    it('hides suppressed findings by default and shows them, with the reason, behind the suppressed filter', () => {
      const ids = seedSecurity(db);
      const only = getSecurityFindings(db, COMMIT_A, { suppressed: true });
      expect(only.total).toBe(1);
      expect(only.findings).toHaveLength(1);
      expect(only.findings[0]).toMatchObject({ id: ids.deser, suppressed: true, suppression: 'inline', severity: 'critical' });
      const all = getSecurityFindings(db, COMMIT_A, { suppressed: 'all' });
      expect(all.total).toBe(6);
      expect(getSecurityFindings(db, COMMIT_A, { suppressed: false }).total).toBe(5);
    });

    it('applies the limit after sorting, keeping the full total', () => {
      const ids = seedSecurity(db);
      const r = getSecurityFindings(db, COMMIT_A, { limit: 2 });
      expect(r.total).toBe(5);
      expect(r.findings.map((f) => f.id)).toEqual([ids.sql, ids.exec]);
      expect(getSecurityFindings(db, COMMIT_A, { limit: -3 }).findings).toHaveLength(5);
      expect(DEFAULT_SECURITY_LIMIT).toBeGreaterThan(0);
    });

    it('answers an empty list for an unknown commit', () => {
      seedSecurity(db);
      expect(getSecurityFindings(db, COMMIT_B)).toEqual({ commitSha: COMMIT_B, total: 0, findings: [] });
    });
  });

  describe('getSecurityFinding', () => {
    it('returns the detail with the rule message, fix, CWE, OWASP, evidence, symbol and reaching entry points', () => {
      const ids = seedSecurity(db);
      const rule = RULES.get('js-child-process-exec');
      const d = getSecurityFinding(db, COMMIT_A, ids.exec);
      expect(d).toMatchObject({
        id: ids.exec,
        ruleId: 'js-child-process-exec',
        title: rule.title,
        message: rule.message,
        fix: rule.fix,
        cwe: rule.cwe,
        owasp: rule.owasp,
        owaspName: 'Injection',
        severity: 'high',
        confidence: 'high',
        evidence: ['source', 'reach'],
        entryPointsReached: 2,
        reach: 'call',
        path: 'src/users.js',
        startLine: 4,
        endLine: 4,
        symbol: { id: ids.findUser, name: 'findUser', qualifiedName: 'users.findUser', kind: 'function', startLine: 1, endLine: 8 },
        suppressed: false,
        suppression: null,
      });
      // Production entry points only (the test entry point is left out); the
      // route's handler walks to findUser by call, main reaches the file only.
      expect(d.entryPoints).toEqual([
        { entryId: HTTP, kind: 'http_route', rule: 'express', label: 'GET /users', path: 'src/routes.js', line: 3, reach: 'call' },
        { entryId: MAIN, kind: 'main', rule: 'package_json_main', label: 'src/index.js', path: 'src/index.js', line: 1, reach: 'import' },
      ]);
    });

    it('lists no entry points for an unreached finding, and a null symbol at top level', () => {
      const ids = seedSecurity(db);
      const d = getSecurityFinding(db, COMMIT_A, ids.weakHash);
      expect(d.symbol).toBeNull();
      expect(d.entryPoints).toEqual([]);
      expect(d.owaspName).toBe('Cryptographic Failures');
    });

    it('answers null for an unknown id or a finding of another commit', () => {
      const ids = seedSecurity(db);
      expect(getSecurityFinding(db, COMMIT_A, 999_999)).toBeNull();
      expect(getSecurityFinding(db, COMMIT_B, ids.exec)).toBeNull();
    });

    it('falls back to the rule id as title, with no message or fix, for a rule the catalogue no longer has', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: FILES });
      const id = Number(
        db
          .prepare(
            `INSERT INTO metric_security_finding (commit_sha, path, start_line, end_line, rule_id, language, cwe, owasp, severity,
               confidence, evidence, entry_points_reached, reach, symbol_id, suppressed, suppression)
             VALUES (?, 'src/util.js', 1, 1, 'gone-rule', 'javascript', '["CWE-1"]', 'A99', 'low', 'low', 'not json', 0, 'none', NULL, 0, NULL)`,
          )
          .run(COMMIT_A).lastInsertRowid,
      );
      expect(getSecurityFinding(db, COMMIT_A, id)).toMatchObject({
        title: 'gone-rule',
        message: null,
        fix: null,
        cwe: ['CWE-1'],
        owasp: 'A99',
        owaspName: null,
        evidence: [],
      });
    });
  });

  describe('getFileSecurityLines', () => {
    it('returns the unsuppressed finding lines of one file for the gutter, by line, with the suppressed count', () => {
      const ids = seedSecurity(db);
      const r = getFileSecurityLines(db, COMMIT_A, 'app/views.py');
      expect(r).toEqual({
        path: 'app/views.py',
        suppressed: 0,
        lines: [
          { id: ids.pySql, line: 3, startLine: 3, endLine: 3, ruleId: 'py-sql-string', title: RULES.get('py-sql-string').title, severity: 'high', confidence: 'medium' },
          { id: ids.pyRandom, line: 9, startLine: 9, endLine: 9, ruleId: 'py-insecure-random', title: RULES.get('py-insecure-random').title, severity: 'medium', confidence: 'medium' },
        ],
      });
      const util = getFileSecurityLines(db, COMMIT_A, 'src/util.js');
      expect(util.lines.map((l) => l.id)).toEqual([ids.weakHash]);
      expect(util.suppressed).toBe(1);
    });

    it('answers no lines for a file without findings', () => {
      seedSecurity(db);
      expect(getFileSecurityLines(db, COMMIT_A, 'src/index.js')).toEqual({ path: 'src/index.js', suppressed: 0, lines: [] });
    });
  });

  it('returns plain, structured-clone-safe objects for IPC', () => {
    const ids = seedSecurity(db);
    for (const v of [
      getSecurityStats(db, COMMIT_A),
      getSecurityFindings(db, COMMIT_A, { suppressed: 'all' }),
      getSecurityFinding(db, COMMIT_A, ids.exec),
      getFileSecurityLines(db, COMMIT_A, 'src/util.js'),
    ]) {
      expect(JSON.parse(JSON.stringify(v))).toEqual(v);
      expect(structuredClone(v)).toEqual(v);
    }
  });
});
