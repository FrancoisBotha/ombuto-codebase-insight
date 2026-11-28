// SECF-009 (epic 29 §3 Reporting, §13 step 7): the Load reporting stage's
// security risks. The top high-confidence, unsuppressed rows of
// metric_security_finding become report_risk rows (category 'security',
// target_kind 'security_finding', target_ref the finding's `path:start-end`),
// ranked with the other risks (secrets, dependencies, ...). Overview's risks
// list shows them and a click opens Files at the finding's lines.
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { RISK_PROVIDERS, SECURITY_RISK_LIMIT } from '../../../src/worker/report/providers.js';
import { parseSecurityRef } from '../../../src/shared/report/securityRef.js';
import { getReportRisks } from '../../../src/main/queries/reportQueries.js';
import { riskLink } from '../../../src/renderer/lib/overviewModel.js';
import { detect } from '../../../src/shared/secretRules.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../main/queries/seedInsightDb.js';
import { AWS_ACCESS_KEY } from '../../fixtures/secrets/secretCases.js';

const T = 1_700_000_000;
const ROOT = path.resolve(import.meta.dirname, '../../..');
const FILES = [
  { path: 'src/app.js', lines: 40 },
  { path: 'src/db.py', lines: 30 },
];

describe('load_reporting · security risks (SECF-009)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
  });
  afterEach(() => t.cleanup());

  const runAll = () =>
    runPipeline({
      db,
      stages: [transformStage, loadReportingStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T },
    });
  const runLoadOnly = (ctx = {}) => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A, ...ctx }))();
  const securityRisks = () =>
    db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND category = 'security' ORDER BY rank").all(COMMIT_A);

  function finding(over = {}) {
    const f = {
      path: 'src/db.py',
      startLine: 12,
      endLine: 12,
      ruleId: 'py-sql-string',
      language: 'python',
      cwe: '["CWE-89"]',
      owasp: 'A03',
      severity: 'high',
      confidence: 'high',
      evidence: '["pattern","interpolated","source","reach"]',
      entryPointsReached: 2,
      reach: 'call',
      suppressed: 0,
      suppression: null,
      ...over,
    };
    db.prepare(
      `INSERT INTO metric_security_finding (commit_sha, path, start_line, end_line, rule_id, language, cwe, owasp,
         severity, confidence, evidence, entry_points_reached, reach, symbol_id, suppressed, suppression)
       VALUES (@commitSha, @path, @startLine, @endLine, @ruleId, @language, @cwe, @owasp,
         @severity, @confidence, @evidence, @entryPointsReached, @reach, NULL, @suppressed, @suppression)`,
    ).run({ commitSha: COMMIT_A, ...f });
    return f;
  }

  it('documents category security and target_kind security_finding on report_risk in Schema.ddl', () => {
    const ddl = fs.readFileSync(path.join(ROOT, 'docs/Data Model/Schema.ddl'), 'utf8');
    const block = ddl.slice(ddl.indexOf('CREATE TABLE report_risk'), ddl.indexOf(');', ddl.indexOf('CREATE TABLE report_risk')));
    expect(block).toMatch(/category[^\n]*--[^\n]*\bsecurity\b/);
    expect(block).toMatch(/target_kind[^\n]*--[^\n]*\bsecurity_finding\b/);
  });

  it('registers a security risk provider', () => {
    expect(RISK_PROVIDERS.map((p) => p.id)).toContain('security');
    expect(SECURITY_RISK_LIMIT).toBeGreaterThan(0);
  });

  it('writes a risk per high-confidence, unsuppressed finding, targeting its lines', () => {
    expect(runAll().status).toBe('done');
    finding({ startLine: 12, endLine: 14 });
    finding({ path: 'src/app.js', startLine: 5, endLine: 5, ruleId: 'js-child-process-exec', language: 'javascript', cwe: '["CWE-78"]', severity: 'critical' });
    finding({ startLine: 20, endLine: 20, confidence: 'medium' });
    finding({ startLine: 22, endLine: 22, confidence: 'low' });
    finding({ startLine: 25, endLine: 25, suppressed: 1, suppression: 'inline' });
    runLoadOnly();
    const risks = securityRisks();
    expect(risks).toHaveLength(2);
    const [first, second] = risks;
    expect(first).toMatchObject({ category: 'security', target_kind: 'security_finding', severity: 'critical', target_ref: 'src/app.js:5-5' });
    expect(first.title).toContain('src/app.js:5');
    expect(first.detail).toContain('js-child-process-exec');
    expect(first.detail).toContain('CWE-78');
    expect(second).toMatchObject({ category: 'security', target_kind: 'security_finding', severity: 'high', target_ref: 'src/db.py:12-14' });
    expect(second.title).toContain('src/db.py:12');
    expect(second.detail).toContain('CWE-89');
    // Never source text: the risk names locations, rules and evidence only.
    expect(first.detail).toMatch(/entry point/);
  });

  it('caps security risks at SECURITY_RISK_LIMIT, most severe and most reached first', () => {
    runAll();
    for (let i = 0; i < SECURITY_RISK_LIMIT + 3; i++) finding({ startLine: 100 + i, endLine: 100 + i, severity: 'medium', entryPointsReached: i });
    runLoadOnly();
    const risks = securityRisks();
    expect(risks).toHaveLength(SECURITY_RISK_LIMIT);
    const lines = risks.map((r) => parseSecurityRef(r.target_ref).startLine);
    expect(lines[0]).toBe(100 + SECURITY_RISK_LIMIT + 2);
  });

  it('ranks security risks with secrets and dependencies by severity, secrets first within a severity', () => {
    runAll();
    db.prepare(
      `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
         latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
       VALUES (?, 'package-lock.json', 'npm', 'request', '2.88.2', 1, 0, 'checked', 'checked', '2.88.2', 0, 0, 1, 'MIT', 'ok', 0, NULL)`,
    ).run(COMMIT_A);
    for (const f of detect(`const key = "${AWS_ACCESS_KEY}";\n`)) {
      db.prepare(
        `INSERT INTO metric_secret_finding (commit_sha, path, line, rule_id, masked_preview, entropy, first_seen_sha)
         VALUES (?, 'src/app.js', ?, ?, ?, ?, NULL)`,
      ).run(COMMIT_A, f.line, f.ruleId, f.maskedPreview, f.entropy);
    }
    finding({ severity: 'critical' });
    finding({ startLine: 30, endLine: 30, severity: 'low' });
    runLoadOnly();
    const all = db.prepare('SELECT * FROM report_risk WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A);
    expect(all[0]).toMatchObject({ category: 'secret', severity: 'critical' });
    expect(all[1]).toMatchObject({ category: 'security', severity: 'critical' });
    expect(all.some((r) => r.category === 'dependency')).toBe(true);
    const order = ['critical', 'high', 'medium', 'low'];
    for (let i = 1; i < all.length; i++) expect(order.indexOf(all[i].severity)).toBeGreaterThanOrEqual(order.indexOf(all[i - 1].severity));
  });

  it('writes nothing when there are no findings', () => {
    runAll();
    expect(securityRisks()).toEqual([]);
  });

  it("reaches Overview's risks, and a click opens Files at the finding's lines", () => {
    runAll();
    finding({ startLine: 12, endLine: 14 });
    runLoadOnly();
    const risk = getReportRisks(db, COMMIT_A).risks.find((r) => r.category === 'security');
    expect(risk).toMatchObject({ targetKind: 'security_finding', targetRef: 'src/db.py:12-14', level: 'warning' });
    expect(riskLink(risk)).toEqual({
      id: 'file',
      extra: { fsel: 'src/db.py', sel: 'src/db.py', ftab: 'metrics' },
      lines: { path: 'src/db.py', startLine: 12, endLine: 14 },
    });
  });
});

describe('parseSecurityRef / riskLink for security findings', () => {
  it('parses path:start-end, including paths with colons', () => {
    expect(parseSecurityRef('src/a.js:3-7')).toEqual({ path: 'src/a.js', startLine: 3, endLine: 7 });
    expect(parseSecurityRef('c:/weird:name.js:9-9')).toEqual({ path: 'c:/weird:name.js', startLine: 9, endLine: 9 });
    expect(parseSecurityRef('nolines')).toBeNull();
    expect(parseSecurityRef(null)).toBeNull();
  });

  it('falls back to opening Files on the path when the ref has no lines', () => {
    expect(riskLink({ category: 'security', targetKind: 'security_finding', targetRef: 'bad' }))
      .toEqual({ id: 'file', extra: { fsel: 'bad', sel: 'bad', ftab: 'metrics' } });
  });
});

describe('Overview help (SECF-009)', () => {
  it('mentions security risks', () => {
    const md = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/overview.md'), 'utf8');
    expect(md).toMatch(/security/i);
  });
});
