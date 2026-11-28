// SECRT-004 (epic 9 FR-060, NFR-015): the Load reporting stage's secret
// signals. A secret sub-score from metric_secret_finding feeds the health
// score; one risk per finding (category 'secret', target_kind 'secret') goes
// to report_risk: critical for provider-key rules, high (WARNING level) for
// entropy-only hits, ranked with the other risks. When the secret scan was
// off for the run there is no sub-score ("Not analysed" on Overview), never a
// perfect one. Risk text, sub-score detail and IPC payloads carry only the
// masked preview.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { RISK_PROVIDERS, SUBSCORE_PROVIDERS } from '../../../src/worker/report/providers.js';
import {
  SECRET_ENTROPY_CREDIT,
  SECRET_PROVIDER_CREDIT,
  WEIGHTS,
  secretScore,
} from '../../../src/shared/report/healthScore.js';
import { detect } from '../../../src/shared/secretRules.js';
import { riskLevel } from '../../../src/shared/report/scoreTone.js';
import { getReportOverview, getReportRisks } from '../../../src/main/queries/reportQueries.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../main/queries/seedInsightDb.js';
import { AWS_ACCESS_KEY, GENERIC_API_KEY, STRIPE_SECRET } from '../../fixtures/secrets/secretCases.js';

const T = 1_700_000_000;
const FILES = [
  { path: 'src/app.js', lines: 40 },
  { path: 'config/settings.js', lines: 20 },
];

const provider = (over = {}) => ({ ruleId: 'aws-access-key-id', kind: 'provider', ...over });
const entropy = (over = {}) => ({ ruleId: 'generic-high-entropy', kind: 'entropy', ...over });

describe('secretScore (pure)', () => {
  it('is null when the secret scan was off, even with no findings', () => {
    expect(secretScore([], { scanned: false })).toBeNull();
    expect(secretScore([provider()], { scanned: false })).toBeNull();
  });

  it('is 100 when the scan ran and found nothing', () => {
    const r = secretScore([], { scanned: true });
    expect(r.score).toBe(100);
    expect(r.detail).toMatchObject({ findings: 0, provider: 0, entropy: 0 });
    expect(secretScore(null).score).toBe(100);
  });

  it('drops hard for a provider key and less for an entropy-only hit', () => {
    const p = secretScore([provider()]).score;
    const e = secretScore([entropy()]).score;
    expect(p).toBeLessThan(e);
    expect(e).toBeLessThan(100);
    expect(p).toBeCloseTo(100 * SECRET_PROVIDER_CREDIT, 1);
    expect(e).toBeCloseTo(100 * SECRET_ENTROPY_CREDIT, 1);
    expect(SECRET_PROVIDER_CREDIT).toBeLessThan(SECRET_ENTROPY_CREDIT);
  });

  it('keeps dropping with more findings, stays within 0..100 and reports counts by kind and rule', () => {
    const one = secretScore([provider()]).score;
    const many = secretScore([provider(), provider({ ruleId: 'stripe-key' }), entropy(), entropy()]);
    expect(many.score).toBeLessThan(one);
    expect(many.score).toBeGreaterThanOrEqual(0);
    const lots = secretScore(Array.from({ length: 60 }, () => provider()));
    expect(lots.score).toBeGreaterThanOrEqual(0);
    expect(many.detail).toMatchObject({
      findings: 4,
      provider: 2,
      entropy: 2,
      rules: { 'aws-access-key-id': 1, 'stripe-key': 1, 'generic-high-entropy': 2 },
    });
  });
});

describe('load_reporting · secret sub-score and risks (SECRT-004)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
  });
  afterEach(() => t.cleanup());

  const runAll = (startRun = {}) =>
    runPipeline({
      db,
      stages: [transformStage, loadReportingStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T, ...startRun },
    });
  const runLoadOnly = (ctx = {}) => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A, ...ctx }))();
  const subscore = (key) => db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ? AND score_key = ?').get(COMMIT_A, key);
  const snapshot = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);
  const secretRisks = () =>
    db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND category = 'secret' ORDER BY rank").all(COMMIT_A);

  /** Runs the real detector over `text` and stores its findings for `path`, as the scan stage would. */
  function scanInto(path, text) {
    const found = detect(text);
    for (const f of found) {
      db.prepare(
        `INSERT INTO metric_secret_finding (commit_sha, path, line, rule_id, masked_preview, entropy, first_seen_sha)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`,
      ).run(COMMIT_A, path, f.line, f.ruleId, f.maskedPreview, f.entropy);
    }
    return found;
  }

  it('registers the secret sub-score and risk providers with a weight in the scoring module', () => {
    expect(SUBSCORE_PROVIDERS.map((p) => p.key)).toContain('secrets');
    expect(SUBSCORE_PROVIDERS.find((p) => p.key === 'secrets').label).toBe('Secrets');
    expect(WEIGHTS.secrets).toBeGreaterThan(0);
    expect(RISK_PROVIDERS.map((p) => p.id)).toContain('secret');
  });

  it('writes the secret sub-score from metric_secret_finding and includes it in the health score', () => {
    expect(runAll().status).toBe('done');
    scanInto('src/app.js', `const key = "${AWS_ACCESS_KEY}";\n`);
    scanInto('config/settings.js', `\n\napi_key = "${GENERIC_API_KEY}"\n`);
    runLoadOnly({ secretScan: true });
    const row = subscore('secrets');
    expect(row).toBeDefined();
    expect(row.score).toBeGreaterThanOrEqual(0);
    expect(row.score).toBeLessThan(100);
    expect(JSON.parse(row.detail)).toMatchObject({ findings: 2, provider: 1, entropy: 1 });
    const rows = db.prepare('SELECT score, weight FROM report_subscore WHERE commit_sha = ?').all(COMMIT_A);
    expect(row.weight).toBeGreaterThan(0);
    expect(rows.reduce((n, r) => n + r.weight, 0)).toBeCloseTo(1);
    expect(snapshot().health_score).toBeCloseTo(rows.reduce((n, r) => n + r.score * r.weight, 0), 0);
    const ov = getReportOverview(db, COMMIT_A);
    expect(ov.subscores.find((s) => s.key === 'secrets')).toMatchObject({ status: 'analysed', label: 'Secrets' });
  });

  it('scores 100 when the scan ran (the default) and found nothing', () => {
    runAll();
    expect(subscore('secrets')).toMatchObject({ score: 100 });
    expect(secretRisks()).toEqual([]);
  });

  it('writes no sub-score (Not analysed, not 100) when the secret scan was off for the run', () => {
    expect(runAll({ secretScan: false }).status).toBe('done');
    expect(subscore('secrets')).toBeUndefined();
    expect(secretRisks()).toEqual([]);
    const ov = getReportOverview(db, COMMIT_A);
    expect(ov.subscores.find((s) => s.key === 'secrets')).toMatchObject({ status: 'not_analysed', score: null });
    // Re-running the stage with the scan off ignores any findings left behind.
    scanInto('src/app.js', `const key = "${AWS_ACCESS_KEY}";\n`);
    runLoadOnly({ secretScan: false });
    expect(subscore('secrets')).toBeUndefined();
    expect(secretRisks()).toEqual([]);
  });

  it('writes a critical risk per provider-key finding and a warning-level (high) risk per entropy-only hit', () => {
    runAll();
    scanInto('src/app.js', `const key = "${AWS_ACCESS_KEY}";\n`);
    scanInto('config/settings.js', `\n\napi_key = "${GENERIC_API_KEY}"\n`);
    runLoadOnly();
    const risks = secretRisks();
    expect(risks).toHaveLength(2);
    const ids = db.prepare('SELECT id, rule_id, masked_preview FROM metric_secret_finding WHERE commit_sha = ?').all(COMMIT_A);
    const aws = ids.find((f) => f.rule_id === 'aws-access-key-id');
    const gen = ids.find((f) => f.rule_id === 'generic-high-entropy');
    const [first, second] = risks;
    expect(first).toMatchObject({ category: 'secret', target_kind: 'secret', severity: 'critical', target_ref: String(aws.id) });
    expect(first.title).toContain('AWS access key ID');
    expect(first.title).toContain('src/app.js:1');
    expect(first.detail).toContain(aws.masked_preview);
    expect(second).toMatchObject({ category: 'secret', target_kind: 'secret', severity: 'high', target_ref: String(gen.id) });
    expect(second.title).toContain('config/settings.js:3');
    expect(second.detail).toContain(gen.masked_preview);
    expect(riskLevel(first.severity)).toBe('critical');
    expect(riskLevel(second.severity)).toBe('warning');
  });

  it('ranks secret risks at the top of the risks, alongside the existing ones', () => {
    runAll();
    db.prepare(
      `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
         latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
       VALUES (?, 'package-lock.json', 'npm', 'request', '2.88.2', 1, 0, 'checked', 'checked', '2.88.2', 0, 0, 1, 'MIT', 'ok', 0, NULL)`,
    ).run(COMMIT_A);
    scanInto('config/settings.js', `api_key = "${GENERIC_API_KEY}"\n`);
    scanInto('src/app.js', `const key = "${AWS_ACCESS_KEY}";\n`);
    runLoadOnly();
    const all = db.prepare('SELECT * FROM report_risk WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A);
    expect(all[0]).toMatchObject({ rank: 1, category: 'secret', severity: 'critical' });
    expect(all.some((r) => r.category === 'dependency')).toBe(true);
    const order = ['critical', 'high', 'medium', 'low'];
    for (let i = 1; i < all.length; i++) {
      expect(order.indexOf(all[i].severity)).toBeGreaterThanOrEqual(order.indexOf(all[i - 1].severity));
    }
  });

  it('never puts a full secret value in risk text, sub-score detail or the IPC payloads (NFR-015)', () => {
    runAll();
    const secrets = [AWS_ACCESS_KEY, STRIPE_SECRET, GENERIC_API_KEY];
    scanInto('src/app.js', `const a = "${AWS_ACCESS_KEY}";\nconst s = "${STRIPE_SECRET}";\n`);
    scanInto('config/settings.js', `api_key = "${GENERIC_API_KEY}"\n`);
    runLoadOnly();
    expect(secretRisks().length).toBe(3);
    const stored = JSON.stringify({
      risks: db.prepare('SELECT * FROM report_risk WHERE commit_sha = ?').all(COMMIT_A),
      subscores: db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ?').all(COMMIT_A),
      ipc: [getReportRisks(db, COMMIT_A), getReportOverview(db, COMMIT_A)],
    });
    for (const s of secrets) expect(stored).not.toContain(s);
    expect(stored).toContain('*');
  });
});
