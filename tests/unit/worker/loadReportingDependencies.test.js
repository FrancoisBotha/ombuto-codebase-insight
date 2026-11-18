// DEPHL-007 (epic 8 FR-055): the Load reporting stage's dependency signals. A
// dependency sub-score from metric_dependency feeds the health score; risks
// (category 'dependency') for critical/high advisories, deprecated direct
// dependencies and licence flags go to report_risk, ranked with the other
// risks; and a commit whose packages are all not_checked gets no sub-score
// ("Not analysed" on Overview), never a perfect one.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage, runLoadReporting } from '../../../src/worker/stages/loadReporting.js';
import { RISK_PROVIDERS, SUBSCORE_PROVIDERS } from '../../../src/worker/report/providers.js';
import {
  ADVISORY_CREDIT,
  DEPENDENCY_DIRECT_WEIGHT,
  WEIGHTS,
  dependencyScore,
} from '../../../src/shared/report/healthScore.js';
import { getReportOverview } from '../../../src/main/queries/reportQueries.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../main/queries/seedInsightDb.js';

const T = 1_700_000_000;
const FILES = [
  { path: 'src/app.js', lines: 40 },
  { path: 'package-lock.json', lines: 10 },
];

const clean = (over = {}) => ({
  checkStatus: 'checked',
  isDirect: true,
  isDev: false,
  isDeprecated: false,
  majorBehind: 0,
  licenseFlag: 'ok',
  maxSeverity: null,
  ...over,
});

describe('dependencyScore (pure)', () => {
  it('is null without packages or when every package is not_checked', () => {
    expect(dependencyScore([])).toBeNull();
    expect(dependencyScore(null)).toBeNull();
    expect(dependencyScore([clean({ checkStatus: 'not_checked' }), clean({ checkStatus: 'not_checked', isDirect: false })])).toBeNull();
  });

  it('is 100 when every checked package is clean and ignores not_checked packages', () => {
    const r = dependencyScore([clean(), clean({ isDirect: false }), clean({ checkStatus: 'not_checked', maxSeverity: null })]);
    expect(r.score).toBe(100);
    expect(r.detail).toMatchObject({ packages: 3, checked: 2, not_checked: 1 });
  });

  it('drops with advisories (critical worst), deprecation, licence flags and major versions behind', () => {
    const base = [clean(), clean()];
    const crit = dependencyScore([clean({ maxSeverity: 'critical' }), clean()]).score;
    const high = dependencyScore([clean({ maxSeverity: 'high' }), clean()]).score;
    const low = dependencyScore([clean({ maxSeverity: 'low' }), clean()]).score;
    expect(dependencyScore(base).score).toBe(100);
    expect(crit).toBeLessThan(high);
    expect(high).toBeLessThan(low);
    expect(low).toBeLessThan(100);
    expect(dependencyScore([clean({ isDeprecated: true }), clean()]).score).toBeLessThan(100);
    expect(dependencyScore([clean({ licenseFlag: 'copyleft' }), clean()]).score).toBeLessThan(100);
    expect(dependencyScore([clean({ majorBehind: 2 }), clean()]).score).toBeLessThan(100);
    expect(ADVISORY_CREDIT.critical).toBe(0);
  });

  it('weights direct dependencies more than transitive ones', () => {
    expect(DEPENDENCY_DIRECT_WEIGHT).toBeGreaterThan(1);
    const directBad = dependencyScore([clean({ maxSeverity: 'critical' }), clean({ isDirect: false })]).score;
    const transitiveBad = dependencyScore([clean({ maxSeverity: 'critical', isDirect: false }), clean()]).score;
    expect(directBad).toBeLessThan(transitiveBad);
  });

  it('stays within 0..100 and reports the counts behind it', () => {
    const r = dependencyScore([
      clean({ maxSeverity: 'critical', isDeprecated: true, licenseFlag: 'copyleft', majorBehind: 3 }),
      clean({ isDirect: false, maxSeverity: 'high' }),
      clean({ isDirect: false, licenseFlag: 'unknown' }),
    ]);
    expect(r.score).toBeGreaterThanOrEqual(0);
    expect(r.score).toBeLessThan(100);
    expect(r.detail).toMatchObject({
      checked: 3,
      direct: 1,
      vulnerable: { critical: 1, high: 1 },
      deprecated: 1,
      license_flags: { copyleft: 1, unknown: 1 },
      major_behind: 1,
    });
  });
});

describe('load_reporting · dependency sub-score and risks (DEPHL-007)', () => {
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
  const runLoadOnly = () => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();
  const subscore = (key) => db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ? AND score_key = ?').get(COMMIT_A, key);
  const snapshot = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);
  const depRisks = () =>
    db.prepare("SELECT * FROM report_risk WHERE commit_sha = ? AND category = 'dependency' ORDER BY rank").all(COMMIT_A);

  function dep(p) {
    const row = {
      lockfilePath: 'package-lock.json',
      ecosystem: 'npm',
      version: '1.0.0',
      isDirect: 1,
      isDev: 0,
      checkStatus: 'checked',
      latestVersion: '1.0.0',
      isOutdated: 0,
      majorBehind: 0,
      isDeprecated: 0,
      license: 'MIT',
      licenseFlag: 'ok',
      advisoryCount: 0,
      maxSeverity: null,
      ...p,
    };
    if (row.checkStatus === 'not_checked') {
      Object.assign(row, { latestVersion: null, isOutdated: null, majorBehind: null, isDeprecated: null, license: null, licenseFlag: null });
    }
    db.prepare(
      `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status,
         latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
       VALUES (@commitSha, @lockfilePath, @ecosystem, @package, @version, @isDirect, @isDev, @checkStatus,
         @latestVersion, @isOutdated, @majorBehind, @isDeprecated, @license, @licenseFlag, @advisoryCount, @maxSeverity)`,
    ).run({ commitSha: COMMIT_A, ...row });
  }

  function advisory(id, pkg, version, severity, summary = `Problem in ${pkg}`) {
    db.prepare(
      `INSERT OR IGNORE INTO raw_advisory (id, ecosystem, package, summary, severity, cvss_score, affected, published_at, fetched_at)
       VALUES (?, 'npm', ?, ?, ?, NULL, '[]', NULL, ?)`,
    ).run(id, pkg, summary, severity, T);
    db.prepare(
      `INSERT INTO metric_dependency_advisory (commit_sha, ecosystem, package, version, advisory_id) VALUES (?, 'npm', ?, ?, ?)`,
    ).run(COMMIT_A, pkg, version, id);
  }

  it('registers the dependency sub-score and risk providers with a weight in the scoring module', () => {
    expect(SUBSCORE_PROVIDERS.map((p) => p.key)).toContain('dependencies');
    expect(WEIGHTS.dependencies).toBeGreaterThan(0);
    expect(RISK_PROVIDERS.map((p) => p.id)).toEqual(
      expect.arrayContaining(['dependency_advisory', 'dependency_deprecated', 'dependency_license']),
    );
  });

  it('writes the dependency sub-score from metric_dependency and includes it in the health score', () => {
    expect(runAll().status).toBe('done');
    dep({ package: 'left-pad' });
    dep({ package: 'lodash', version: '4.17.20', maxSeverity: 'high', advisoryCount: 1 });
    advisory('GHSA-lo-1', 'lodash', '4.17.20', 'high');
    runLoadOnly();
    const row = subscore('dependencies');
    expect(row).toBeDefined();
    expect(row.score).toBeGreaterThan(0);
    expect(row.score).toBeLessThan(100);
    expect(JSON.parse(row.detail)).toMatchObject({ packages: 2, checked: 2, not_checked: 0, vulnerable: { high: 1 } });
    const rows = db.prepare('SELECT score, weight FROM report_subscore WHERE commit_sha = ?').all(COMMIT_A);
    expect(row.weight).toBeGreaterThan(0);
    expect(rows.reduce((n, r) => n + r.weight, 0)).toBeCloseTo(1);
    expect(snapshot().health_score).toBeCloseTo(rows.reduce((n, r) => n + r.score * r.weight, 0), 0);
    const ov = getReportOverview(db, COMMIT_A);
    expect(ov.subscores.find((s) => s.key === 'dependencies')).toMatchObject({ status: 'analysed', label: 'Dependencies' });
  });

  it('writes no sub-score (Not analysed, not 100) when every package is not_checked', () => {
    runAll();
    dep({ package: 'left-pad', checkStatus: 'not_checked' });
    dep({ package: 'lodash', checkStatus: 'not_checked', isDirect: 0 });
    runLoadOnly();
    expect(subscore('dependencies')).toBeUndefined();
    expect(depRisks()).toEqual([]);
    const ov = getReportOverview(db, COMMIT_A);
    expect(ov.subscores.find((s) => s.key === 'dependencies')).toMatchObject({ status: 'not_analysed', score: null });
  });

  it('writes no sub-score for a repo without lockfiles', () => {
    runAll();
    expect(subscore('dependencies')).toBeUndefined();
  });

  it('writes a risk per critical/high advisory package (not for moderate/low), once per package version', () => {
    runAll();
    dep({ package: 'lodash', version: '4.17.20', maxSeverity: 'critical', advisoryCount: 2 });
    dep({ package: 'lodash', version: '4.17.20', lockfilePath: 'web/package-lock.json', maxSeverity: 'critical', advisoryCount: 2 });
    advisory('GHSA-lo-1', 'lodash', '4.17.20', 'critical', 'Prototype pollution');
    advisory('GHSA-lo-2', 'lodash', '4.17.20', 'moderate');
    dep({ package: 'minimist', version: '0.0.8', isDirect: 0, maxSeverity: 'high', advisoryCount: 1 });
    advisory('GHSA-mi-1', 'minimist', '0.0.8', 'high');
    dep({ package: 'debug', version: '2.6.0', maxSeverity: 'moderate', advisoryCount: 1 });
    advisory('GHSA-de-1', 'debug', '2.6.0', 'moderate');
    dep({ package: 'ms', version: '0.7.0', maxSeverity: 'low', advisoryCount: 1 });
    advisory('GHSA-ms-1', 'ms', '0.7.0', 'low');
    runLoadOnly();
    const risks = depRisks().filter((r) => /vulnerab/i.test(r.title));
    expect(risks.map((r) => r.target_ref)).toEqual(['lodash@4.17.20', 'minimist@0.0.8']);
    const [lodash, minimist] = risks;
    expect(lodash).toMatchObject({ category: 'dependency', severity: 'critical', target_kind: 'package' });
    expect(lodash.title).toContain('lodash@4.17.20');
    expect(lodash.detail).toContain('GHSA-lo-1');
    expect(lodash.detail).toContain('Prototype pollution');
    expect(lodash.detail).toContain('package-lock.json');
    expect(minimist.severity).toBe('high');
    expect(minimist.detail).toMatch(/transitive/i);
  });

  it('writes a risk per deprecated direct dependency only (not transitive)', () => {
    runAll();
    dep({ package: 'request', version: '2.88.2', isDeprecated: 1 });
    dep({ package: 'har-validator', version: '5.1.5', isDirect: 0, isDeprecated: 1 });
    dep({ package: 'left-pad' });
    runLoadOnly();
    const risks = depRisks().filter((r) => /deprecated/i.test(r.title));
    expect(risks).toHaveLength(1);
    expect(risks[0]).toMatchObject({ category: 'dependency', severity: 'medium', target_kind: 'package', target_ref: 'request@2.88.2' });
    expect(risks[0].title).toContain('request');
  });

  it('writes licence-flag risks for copyleft, unknown and missing licences, copyleft ranked first', () => {
    runAll();
    dep({ package: 'gpl-thing', version: '1.2.3', license: 'GPL-3.0-only', licenseFlag: 'copyleft' });
    dep({ package: 'odd-thing', version: '0.1.0', isDirect: 0, license: 'WTFPL-ish', licenseFlag: 'unknown' });
    dep({ package: 'bare-thing', version: '0.2.0', isDirect: 0, license: null, licenseFlag: 'none' });
    dep({ package: 'left-pad' });
    runLoadOnly();
    const risks = depRisks().filter((r) => /licen[cs]e/i.test(r.title));
    expect(risks.map((r) => r.target_ref)).toEqual(['gpl-thing@1.2.3', 'odd-thing@0.1.0', 'bare-thing@0.2.0']);
    expect(risks[0]).toMatchObject({ category: 'dependency', severity: 'medium', target_kind: 'package' });
    expect(risks[0].detail).toContain('GPL-3.0-only');
    expect(risks.slice(1).every((r) => r.severity === 'low')).toBe(true);
  });

  it('ranks dependency risks with the existing risks by severity', () => {
    runAll();
    dep({ package: 'lodash', version: '4.17.20', maxSeverity: 'critical', advisoryCount: 1 });
    advisory('GHSA-lo-1', 'lodash', '4.17.20', 'critical');
    dep({ package: 'odd-thing', version: '0.1.0', isDirect: 0, licenseFlag: 'unknown' });
    runLoadOnly();
    const all = db.prepare('SELECT * FROM report_risk WHERE commit_sha = ? ORDER BY rank').all(COMMIT_A);
    expect(all[0]).toMatchObject({ rank: 1, category: 'dependency', severity: 'critical' });
    const order = ['critical', 'high', 'medium', 'low'];
    for (let i = 1; i < all.length; i++) {
      expect(order.indexOf(all[i].severity)).toBeGreaterThanOrEqual(order.indexOf(all[i - 1].severity));
    }
  });
});
