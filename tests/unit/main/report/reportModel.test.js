// SHARE-001 (epic 22 FR-151, FR-152): the report model built in main from the
// existing query modules, one test group per section, against a fixture
// insight.db produced by the real Transform, Dependencies & secrets and Load
// reporting stages (./reportFixture.js).
import { describe, it, expect, afterEach } from 'vitest';
import { buildReportModel, DEFAULT_ARCHITECTURE_MODULES } from '../../../../src/main/report/reportModel.js';
import { REPORT_SECTION_KEYS } from '../../../../src/shared/report/reportSections.js';
import { SMELL_COUNTING_RULE, WEIGHTS_VERSION } from '../../../../src/shared/report/healthScore.js';
import { buildReportFixture, CURRENT, PREVIOUS, ALICE, BOB, HEAD_AT } from './reportFixture.js';

const ALL = [...REPORT_SECTION_KEYS];

describe('buildReportModel (SHARE-001)', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  const build = async (fixtureOpts = {}, modelOpts = {}) => {
    fx = await buildReportFixture(fixtureOpts);
    return buildReportModel(fx.db, CURRENT, { sections: ALL, repoName: 'fixture-repo', ...modelOpts });
  };

  describe('model shape', () => {
    it('lists all eleven sections in report order with their availability, and carries the selected ones', async () => {
      const m = await build();
      // XLAP-030: Anti-patterns after Code quality.
      expect(REPORT_SECTION_KEYS).toEqual([
        'summary', 'health', 'trend', 'hotspots', 'risks', 'quality', 'antipatterns', 'deps', 'secrets', 'architecture', 'narrative',
      ]);
      expect(m.available).toBe(true);
      expect(m.commitSha).toBe(CURRENT);
      expect(m.shortSha).toBe(CURRENT.slice(0, 7));
      expect(m.availability.map((a) => a.key)).toEqual(ALL);
      expect(Object.keys(m.sections)).toEqual(ALL);
      for (const key of ALL) {
        expect(m.sections[key].key).toBe(key);
        expect(typeof m.sections[key].label).toBe('string');
        expect(typeof m.sections[key].available).toBe('boolean');
      }
    });

    it('builds only the selected sections, in report order, while availability still covers every section', async () => {
      const m = await build({}, { sections: ['risks', 'summary', 'nope'] });
      expect(Object.keys(m.sections)).toEqual(['summary', 'risks']);
      expect(m.options.sections).toEqual(['summary', 'risks']);
      expect(m.availability.find((a) => a.key === 'health')).toMatchObject({ selected: false, available: true });
      expect(m.availability.find((a) => a.key === 'summary')).toMatchObject({ selected: true });
    });

    it('is plain JSON (survives a structured clone and a JSON round trip unchanged)', async () => {
      const m = await build();
      expect(JSON.parse(JSON.stringify(m))).toEqual(m);
      expect(structuredClone(m)).toEqual(m);
    });

    it('without a report for the commit, every section is unavailable with a reason', async () => {
      const m = await build({ report: false });
      expect(m.available).toBe(false);
      expect(typeof m.reason).toBe('string');
      for (const key of ALL) {
        expect(m.sections[key].available, key).toBe(false);
        expect(m.sections[key].reason, key).toMatch(/\w/);
      }
    });
  });

  describe('summary', () => {
    it('has repo name, branch, commit, analysis date, files, lines, languages, contributors, tested-files share and cycles', async () => {
      const s = (await build()).sections.summary;
      expect(s).toMatchObject({
        available: true,
        reason: null,
        repoName: 'fixture-repo',
        branch: 'main',
        commitSha: CURRENT,
        shortSha: CURRENT.slice(0, 7),
        analysedAt: HEAD_AT + 100,
        committedAt: HEAD_AT,
        files: 5,
        loc: 24, // source and test files only: config/app.env is data (SCORE-005)
        sourceLoc: 22,
        testLoc: 2,
        contributors: 2,
        commits: 4,
        cycles: 0,
      });
      expect(s.languages[0]).toMatchObject({ language: 'javascript', loc: 24 });
      expect(s.languages[0].share).toBeCloseTo(1);
      expect(s.testedFiles).toEqual({ sourceFiles: 3, tested: 1, untested: 2, share: 1 / 3, testFiles: 1 });
    });
  });

  describe('health', () => {
    it('has the score, tone, weights_version, provisional and every sub-score with its status', async () => {
      const h = (await build()).sections.health;
      expect(h.available).toBe(true);
      // provisional-10 (SCORE-002): complexity is line-weighted, 3 of 8 lines credited (37.5, was 75);
      // provisional-11 (SCORE-003): churn concentration is information only, out of the mean (was 55).
      expect(h.score).toBeCloseTo(52.6);
      expect(h.tone).toBeTypeOf('string');
      expect(h.weightsVersion).toBe(WEIGHTS_VERSION);
      expect(h.provisional).toBe(true);
      const byKey = Object.fromEntries(h.subscores.map((s) => [s.key, s]));
      expect(byKey.complexity).toMatchObject({ status: 'analysed', label: 'Complexity' });
      expect(byKey.complexity.score).toBeTypeOf('number');
      expect(byKey.complexity.informationOnly).toBe(false);
      expect(byKey.churn_concentration).toMatchObject({ status: 'analysed', weight: 0, tone: 'neutral', informationOnly: true });
      expect(byKey.secrets.status).toBe('analysed');
      expect(byKey.ownership.status).toBe('analysed');
      for (const s of h.subscores) expect(s).not.toHaveProperty('detail');
      // XLAP-027: the quality sub-score's parts, Anti-patterns in place of smells.
      const labels = byKey.quality.parts.map((x) => x.label);
      expect(labels).toContain('Anti-patterns');
      expect(labels.join(' ')).not.toMatch(/smell/i);
      expect(byKey.complexity).not.toHaveProperty('parts');
    });

    it('notes the registry-unchecked count on the Dependencies sub-score when it is above zero (DEPCK-004)', async () => {
      fx = await buildReportFixture();
      const deps = (m) => m.sections.health.subscores.find((s) => s.key === 'dependencies');
      const model = () => buildReportModel(fx.db, CURRENT, { sections: ['health'], repoName: 'fixture-repo' });
      expect(deps(model()).note ?? null).toBeNull();
      const row = fx.db.prepare("SELECT detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'dependencies'").get(CURRENT);
      const detail = { ...JSON.parse(row.detail), registry_not_checked: 521, registry_not_checked_direct: 6 };
      fx.db.prepare("UPDATE report_subscore SET detail = ? WHERE commit_sha = ? AND score_key = 'dependencies'").run(JSON.stringify(detail), CURRENT);
      expect(deps(model()).note).toBe('521 packages not checked against the registry (6 direct)');
    });

    it('shows the secrets sub-score as off when the secret scan was off', async () => {
      const h = (await build({ secretScan: false }, { secretScan: false })).sections.health;
      const secrets = h.subscores.find((s) => s.key === 'secrets');
      expect(secrets).toMatchObject({ status: 'off', score: null });
      expect(secrets.reason).toMatch(/secret scan/i);
    });

    it('shows the ownership sub-score as off when single-owner risks are not counted for the repo', async () => {
      const h = (await build({ ownershipRisks: false }, { ownershipRisksSetting: false })).sections.health;
      const ownership = h.subscores.find((s) => s.key === 'ownership');
      expect(ownership).toMatchObject({ status: 'off', score: null });
      expect(ownership.reason).toMatch(/off/i);
      expect(h.ownershipRisks).toMatchObject({ counted: false });
    });
  });

  describe('trend', () => {
    it('has the previous snapshot, the score delta and new and resolved risks', async () => {
      const t = (await build()).sections.trend;
      expect(t.available).toBe(true);
      expect(t.previous).toMatchObject({ shortSha: PREVIOUS.slice(0, 7), healthScore: 60 });
      expect(t.health).toMatchObject({ current: 52.6, previous: 60, delta: -7.4, direction: 'down' });
      expect(t.newRisks.length).toBeGreaterThan(0);
      expect(t.resolvedRisks.map((r) => r.title)).toEqual(['Old resolved risk in src/gone.js']);
      expect(t.counts.resolved.total).toBe(1);
      expect(t.counts.new.total).toBe(t.newRisks.length);
    });

    it('is unavailable with a reason when there is no previous snapshot', async () => {
      const t = (await build({ previous: false })).sections.trend;
      expect(t.available).toBe(false);
      expect(t.reason).toMatch(/previous/i);
    });
  });

  describe('hotspots', () => {
    it('has path, churn, complexity and reason, in rank order', async () => {
      const h = (await build()).sections.hotspots;
      expect(h.available).toBe(true);
      // config/app.env is not a source file and scores 0, so it is not ranked (SCORE-006).
      expect(h.total).toBe(2);
      expect(h.hotspots.map((x) => x.path)).toEqual(['src/app.js', 'src/util.js']);
      expect(h.hotspots[0]).toMatchObject({ rank: 1, churnCommits: 4, complexitySum: 31, busFactor: 1 });
      expect(h.hotspots[0].reason).toMatch(/4 commits/);
    });

    it('is unavailable with a reason when there is no analysed history', async () => {
      const h = (await build({ history: false })).sections.hotspots;
      expect(h.available).toBe(false);
      expect(h.reason).toMatch(/history/i);
    });
  });

  describe('risks', () => {
    it('lists the key risks by severity with the category and target, and counts per level', async () => {
      const r = (await build()).sections.risks;
      expect(r.available).toBe(true);
      // src/app.js + src/util.js change together twice only: below
      // MIN_CO_COMMITS (STRAC-006), so no hidden-coupling risk.
      // Ownership risks only for source files (KRISK-001).
      expect(r.risks.length).toBe(8);
      expect(r.risks.filter((x) => x.category === 'ownership').map((x) => x.targetRef).sort()).toEqual(['src/app.js', 'src/util.js']);
      expect(r.risks[0]).toMatchObject({ rank: 1, category: 'secret', severity: 'critical', level: 'critical', targetKind: 'secret' });
      const complexity = r.risks.find((x) => x.category === 'complexity');
      expect(complexity).toMatchObject({ targetKind: 'file', targetRef: 'src/app.js' });
      expect(r.risks.some((x) => x.title.startsWith('Hidden coupling'))).toBe(false);
      expect(r.counts.total).toBe(8);
      expect(r.counts.critical + r.counts.warning + r.counts.info).toBe(8);
    });

    it('describes a secret risk by rule and path only (no masked preview, no line)', async () => {
      const secret = (await build()).sections.risks.risks.find((x) => x.category === 'secret');
      expect(secret.title).toBe('Committed AWS access key ID in config/app.env');
      expect(secret.targetRef).toBe('config/app.env');
      expect(JSON.stringify(secret)).not.toMatch(/\*{4}|Masked|app\.env:2/);
    });
  });

  describe('quality', () => {
    it('has counts for smells, duplication, dead code and TODO age', async () => {
      const q = (await build()).sections.quality;
      expect(q.available).toBe(true);
      // XLAP-027: smells are listed but not scored; the score part is anti-patterns.
      expect(q.smells).toEqual({
        count: expect.any(Number),
        bySeverity: { info: expect.any(Number), warning: expect.any(Number), error: expect.any(Number) },
        scored: false,
        note: SMELL_COUNTING_RULE,
      });
      expect(q.antipatterns).toEqual({
        scored: expect.any(Boolean),
        scoredPairs: expect.any(Number),
        scoredBySeverity: { error: expect.any(Number), warning: expect.any(Number) },
        findings: expect.any(Number),
      });
      expect(q.duplication).toMatchObject({ clusters: 0, instances: 0, duplicatedLines: 0 });
      expect(q.deadCode.count).toBe(3);
      // DEADC-012: the confident count, with the uncounted findings beside it.
      expect(q.deadCode).toMatchObject({ possibleDynamicUse: expect.any(Number), testOnlyUse: expect.any(Number), total: expect.any(Number) });
      expect(q.deadCode.total).toBeGreaterThanOrEqual(q.deadCode.count);
      // The TODO in src/app.js line 3 is blamed to the commit 200 days before HEAD.
      expect(q.todos).toEqual({ count: 1, oldestDays: 200, unknownAge: 0, byAge: { under30: 0, from30to180: 0, from180to365: 1, over365: 0 } });
      expect(JSON.stringify(q)).not.toMatch(/tidy this up/);
    });

    it('has no undocumented-export count (DUPACC-008)', async () => {
      const q = (await build()).sections.quality;
      expect(q).not.toHaveProperty('undocumentedExports');
    });

    it('is unavailable with a reason before the code metrics exist', async () => {
      const q = (await build({ report: false })).sections.quality;
      expect(q.available).toBe(false);
    });
  });

  describe('deps', () => {
    it('has direct and transitive packages, vulnerabilities by severity, outdated packages and licence flags', async () => {
      const d = (await build()).sections.deps;
      expect(d.available).toBe(true);
      expect(d.packages).toEqual({ total: 4, direct: 2, transitive: 2, dev: 1 });
      expect(d.vulnerabilities).toEqual({ packages: 2, critical: 1, high: 1, moderate: 0, low: 0 });
      expect(d.vulnerable.map((p) => p.package)).toEqual(['vitest', 'lodash']);
      expect(d.outdated.count).toBe(2);
      // DEPCK-004: direct dependencies first (lodash), then transitive (left-pad).
      expect(d.outdated.packages.map((p) => p.package)).toEqual(['lodash', 'left-pad']);
      expect(d.outdated.majorBehind).toBe(1);
      expect(d).toMatchObject({ notChecked: 0, registryNotChecked: 0 });
      expect(d.licenseFlags).toEqual([{ ecosystem: 'npm', package: 'gpl-lib', version: '3.1.0', license: 'GPL-3.0', flag: 'copyleft' }]);
    });

    it('orders outdated rows direct first, then runtime before dev, then majors behind descending, then name (DEPCK-004)', async () => {
      fx = await buildReportFixture();
      const dep = fx.db.prepare(
        `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
           latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
         VALUES (?, 'package-lock.json', 'npm', ?, '1.0.0', ?, ?, 'checked', 'checked', '9.0.0', 1, ?, 0, 'MIT', 'ok', 0, NULL)`,
      );
      // [package, direct, dev, majorBehind]
      for (const [pkg, direct, dev, major] of [
        ['@pnpm/huge', 0, 0, 1099],
        ['t-dev', 0, 1, 50],
        ['d-dev', 1, 1, 8],
        ['b-run', 1, 0, 2],
        ['a-run', 1, 0, 2],
        ['c-run', 1, 0, 3],
      ]) {
        dep.run(CURRENT, pkg, direct, dev, major);
      }
      const d = buildReportModel(fx.db, CURRENT, { sections: ['deps'], repoName: 'fixture-repo', packageLimit: 100 }).sections.deps;
      expect(d.outdated.packages.map((p) => p.package)).toEqual(['c-run', 'a-run', 'b-run', 'lodash', 'd-dev', '@pnpm/huge', 'left-pad', 't-dev']);
    });

    it('carries the advisory and registry not-checked counts; a registry-unchecked row is not outdated (DEPCK-004)', async () => {
      fx = await buildReportFixture();
      const dep = fx.db.prepare(
        `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
           latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
         VALUES (?, 'package-lock.json', 'npm', ?, '1.0.0', 1, 0, ?, 'not_checked', ?, ?, ?, 0, NULL, NULL, 0, NULL)`,
      );
      dep.run(CURRENT, 'react', 'checked', '19.0.0', 1, 18); // stale registry values from an older snapshot
      dep.run(CURRENT, 'offline', 'not_checked', null, null, null);
      const d = buildReportModel(fx.db, CURRENT, { sections: ['deps'], repoName: 'fixture-repo' }).sections.deps;
      expect(d).toMatchObject({ notChecked: 1, registryNotChecked: 2 });
      expect(d.outdated.packages.map((p) => p.package)).not.toContain('react');
    });

    it('is unavailable with a reason when the repo has no dependencies', async () => {
      const d = (await build({ dependencies: false })).sections.deps;
      expect(d.available).toBe(false);
      expect(d.reason).toMatch(/no dependencies/i);
    });
  });

  describe('secrets', () => {
    it('has counts by rule and severity plus file paths only', async () => {
      const s = (await build()).sections.secrets;
      expect(s).toMatchObject({ available: true, total: 1, bySeverity: { critical: 1, warning: 0 } });
      expect(s.byRule).toEqual([{ ruleId: 'aws-access-key-id', ruleLabel: 'AWS access key ID', severity: 'critical', count: 1 }]);
      expect(s.paths).toEqual([{ path: 'config/app.env', count: 1 }]);
      expect(JSON.stringify(s)).not.toMatch(/maskedPreview|\*{4}|"line"/);
    });

    it('is unavailable with a reason when the secret scan is off', async () => {
      const s = (await build({ secretScan: false }, { secretScan: false })).sections.secrets;
      expect(s.available).toBe(false);
      expect(s.reason).toMatch(/secret scan is off/i);
    });
  });

  describe('architecture', () => {
    it('carries the epic 17 module graph diagram model', async () => {
      const a = (await build()).sections.architecture;
      expect(a.available).toBe(true);
      expect(a.diagram.type).toBe('module_graph');
      // config/app.env is not code, so config is no module (STRAC-003, FR-236).
      expect(a.diagram.nodes.map((n) => n.id).sort()).toEqual(['module:src', 'module:src/api', 'module:tests']);
      // The tests -> src edge is test-only, hidden by default (epic 48 FR-237).
      expect(a.diagram.edges.length).toBe(1);
      expect(a.diagram.edges.every((e) => e.attrs.testOnly === false)).toBe(true);
      expect(a).toMatchObject({ shownModules: 3, totalModules: 3, limit: DEFAULT_ARCHITECTURE_MODULES, truncated: false, note: null });
    });

    it('caps the graph to the largest modules and says so', async () => {
      const a = (await build({}, { architectureLimit: 2 })).sections.architecture;
      expect(a.diagram.nodes.map((n) => n.id)).toContain('module:src');
      expect(a).toMatchObject({ shownModules: 2, totalModules: 3, truncated: true });
      expect(a.note).toBe('Showing the 2 largest of 3 modules.');
    });
  });

  describe('narrative', () => {
    it('is a placeholder, unavailable until it is generated (SHARE-006)', async () => {
      const n = (await build()).sections.narrative;
      expect(n).toMatchObject({ available: false, aiWritten: true, text: null });
      expect(n.reason).toMatch(/not generated/i);
    });
  });

  describe('contributor names (FR-152)', () => {
    it('replaces names with "Contributor A", "Contributor B", ... using one mapping across the report', async () => {
      const m = await build();
      const json = JSON.stringify(m);
      expect(json).not.toContain(ALICE);
      expect(json).not.toContain(BOB);
      // Alice has the most commits: A; Bob: B. Same mapping in hotspots and risks.
      const hot = m.sections.hotspots.hotspots;
      expect(hot.find((h) => h.path === 'src/app.js').topOwner).toBe('Contributor A');
      expect(hot.find((h) => h.path === 'src/util.js').topOwner).toBe('Contributor B');
      const owners = m.sections.risks.risks.filter((r) => r.category === 'ownership');
      expect(owners.find((r) => r.targetRef === 'src/app.js').detail).toMatch(/^Contributor A wrote/);
      expect(owners.find((r) => r.targetRef === 'src/util.js').detail).toMatch(/^Contributor B wrote/);
      const trendOwner = m.sections.trend.newRisks.find((r) => r.category === 'ownership' && r.targetRef === 'src/util.js');
      expect(trendOwner.detail).toMatch(/^Contributor B wrote/);
      expect(m.contributors).toEqual({ hidden: true, count: 2, automation: 0 });
    });

    it('keeps real names when includeNames is true', async () => {
      const m = await build({}, { includeNames: true });
      const hot = m.sections.hotspots.hotspots;
      expect(hot.find((h) => h.path === 'src/app.js').topOwner).toBe(ALICE);
      expect(m.sections.risks.risks.find((r) => r.targetRef === 'src/util.js' && r.category === 'ownership').detail).toMatch(/^Bob Jones wrote/);
      expect(m.contributors).toEqual({ hidden: false, count: 2, automation: 0 });
      expect(m.options.includeNames).toBe(true);
    });
  });
});
