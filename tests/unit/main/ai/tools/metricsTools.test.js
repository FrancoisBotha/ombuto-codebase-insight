// The curated metrics tools (TOOLS-001, epic 36 §3.2, FR-199, NFR-072) on
// the fixture insight.db. Each tool reuses the src/main/queries/ module its
// screen uses, so the known-answer tests compare the tool's rows with that
// module's answer field for field. Results are { rows, total, truncated }
// with a row cap per tool; tools default to the latest analysed snapshot.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { callTool, listTools } from '../../../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { getReportOverview, getReportRisks, getTopHotspots } from '../../../../../src/main/queries/reportQueries.js';
import { getHotspots, getFileTimeline } from '../../../../../src/main/queries/historyQueries.js';
import { getFileMetrics } from '../../../../../src/main/queries/complexityQueries.js';
import { getFileOwnership } from '../../../../../src/main/queries/ownershipQueries.js';
import { getFlowReach, listFlowReach, getEntryPoints } from '../../../../../src/main/queries/flowQueries.js';
import { getDependencies } from '../../../../../src/main/queries/dependencyQueries.js';
import { getSecretFindings, getFileSecretLines } from '../../../../../src/main/queries/secretQueries.js';
import { getDuplication, getDeadCode, getDocsTodos, getUntestedFiles, getQualityStats } from '../../../../../src/main/queries/qualityQueries.js';
import { buildToolsFixture, COMMIT_A, COMMIT_B, SECRET_VALUE, SECRET_MASKED } from './toolsFixture.js';

describe('curated metrics tools', () => {
  let fx;
  let db;
  const call = async (name, args = {}) => {
    const res = await callTool(name, args, { db });
    if (!res.ok) throw new Error(`${name}: ${res.error.message}`);
    return res.result;
  };

  beforeAll(async () => {
    fx = await buildToolsFixture();
    db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
  });
  afterAll(() => {
    db.close();
    fx.cleanup();
  });

  it('every tool returns { commit, rows, total, truncated } and defaults to the latest analysed snapshot', async () => {
    // describe_schema and run_sql (TOOLS-003) are tested in runSql.test.js.
    for (const t of listTools(['metrics']).filter((x) => !['describe_schema', 'run_sql'].includes(x.name))) {
      const args = t.name === 'get_file_insights' ? { path: 'src/app.js' } : t.name === 'list_quality_findings' ? { kind: 'untested' } : {};
      const r = await call(t.name, args);
      // DEPCK-004: list_dependencies (packages) adds both check counts.
      // QFP-009: the entry point tools add the production and test totals.
      const extra =
        t.name === 'list_dependencies'
          ? ['notChecked', 'registryNotChecked', 'registryNotCheckedDirect']
          : ['list_entry_points', 'list_chokepoints'].includes(t.name)
            ? ['entryPointTotals']
            : [];
      expect(Object.keys(r).sort(), t.name).toEqual(['commit', 'rows', 'total', 'truncated', ...extra].sort());
      expect(r.commit, t.name).toBe(COMMIT_A);
      expect(r.rows.length, t.name).toBeLessThanOrEqual(t.rowCap);
    }
  });

  describe('get_overview (NFR-072)', () => {
    it('equals the Overview queries field for field', async () => {
      const r = await call('get_overview');
      expect(r.total).toBe(1);
      expect(r.truncated).toBe(false);
      const [row] = r.rows;
      const { risks: _r, topHotspots: _h, ...overview } = row;
      expect(overview).toEqual(getReportOverview(db, COMMIT_A));
      const allRisks = getReportRisks(db, COMMIT_A).risks;
      expect(row.risks).toEqual(allRisks.slice(0, row.risks.length));
      expect(row.risks.length).toBe(Math.min(10, allRisks.length));
      expect(row.topHotspots).toEqual(getTopHotspots(db, COMMIT_A, { limit: 6, treemapLimit: 1 }).hotspots);
      expect(row.healthScore).not.toBeNull();
    });

    it('answers for an explicit older commit', async () => {
      const r = await call('get_overview', { commit: COMMIT_B });
      const { risks: _r, topHotspots: _h, ...overview } = r.rows[0];
      expect(r.commit).toBe(COMMIT_B);
      expect(overview).toEqual(getReportOverview(db, COMMIT_B));
    });

    it('passes the repo ownership-risks setting through, as the screen does', async () => {
      const res = await callTool('get_overview', {}, { db, ownershipRisksSetting: false });
      const { risks: _r, topHotspots: _h, ...overview } = res.result.rows[0];
      expect(overview).toEqual(getReportOverview(db, COMMIT_A, { ownershipRisksSetting: false }));
    });
  });

  describe('list_hotspots (NFR-072)', () => {
    it('equals the Hotspots ranking field for field', async () => {
      const r = await call('list_hotspots');
      const screen = getHotspots(db, COMMIT_A).files;
      expect(r.rows).toEqual(screen);
      expect(r.total).toBe(screen.length);
      expect(r.truncated).toBe(false);
    });

    it('ranks by another metric, with a path prefix and limit', async () => {
      const screen = getHotspots(db, COMMIT_A, { metric: 'complexity' }).files.filter((f) => f.path.startsWith('src/'));
      const r = await call('list_hotspots', { metric: 'complexity', path_prefix: 'src/', limit: 2 });
      expect(r.rows).toEqual(screen.slice(0, 2));
      expect(r.total).toBe(screen.length);
      expect(r.truncated).toBe(true);
    });

    it('treats the path prefix as text, not a pattern', async () => {
      const r = await call('list_hotspots', { path_prefix: "%' OR 1=1 --" });
      expect(r.rows).toEqual([]);
      expect(r.total).toBe(0);
    });
  });

  describe('get_file_insights (NFR-072)', () => {
    it('equals the file screens field for field', async () => {
      const r = await call('get_file_insights', { path: 'src/app.js' });
      expect(r.total).toBe(1);
      const [row] = r.rows;
      expect(row.path).toBe('src/app.js');
      expect(row.metrics).toEqual(getFileMetrics(db, COMMIT_A, 'src/app.js'));
      expect(row.churn).toEqual(getFileTimeline(db, COMMIT_A, 'src/app.js'));
      expect(row.ownership).toEqual(getFileOwnership(db, COMMIT_A, 'src/app.js', { limit: 20 }));
      expect(row.flowReach).toEqual(getFlowReach(db, COMMIT_A, 'src/app.js'));
      expect(row.hotspot).toEqual(getHotspots(db, COMMIT_A).files.find((f) => f.path === 'src/app.js'));
      expect(row.tests).toEqual({ isTest: row.hotspot.isTest, hasTest: row.hotspot.hasTest });
      expect(row.secrets).toEqual(getFileSecretLines(db, COMMIT_A, 'src/app.js').lines);
    });

    it('carries the chokepoint marks from flow reach', async () => {
      const [row] = (await call('get_file_insights', { path: 'src/b.js' })).rows;
      expect(row.flowReach.chokepointCount).toBe(2);
      expect(row.flowReach.groups.flatMap((g) => g.entryPoints).every((e) => e.chokepoint)).toBe(true);
    });

    it('an untracked path is an error naming path', async () => {
      const res = await callTool('get_file_insights', { path: 'nope.js' }, { db });
      expect(res).toMatchObject({ ok: false, error: { code: 'invalid_argument', field: 'path' } });
    });

    it('shows secrets masked', async () => {
      const [row] = (await call('get_file_insights', { path: 'src/config.js' })).rows;
      expect(row.secrets.map((s) => s.maskedPreview)).toEqual([SECRET_MASKED]);
      expect(JSON.stringify(row)).not.toContain(SECRET_VALUE);
    });
  });

  describe('list_entry_points', () => {
    it('equals the entry points query, filterable by kind', async () => {
      const all = getEntryPoints(db, COMMIT_A).entryPoints;
      const r = await call('list_entry_points');
      expect(r.rows).toEqual(all);
      expect(r.total).toBe(all.length);
      const http = await call('list_entry_points', { kind: 'http_route' });
      expect(http.rows).toEqual(all.filter((e) => e.kind === 'http_route'));
      expect(http.total).toBe(1);
    });

    // QFP-009 (epic 51 FR-256): production and test entries are totalled apart.
    it('sends the production and test entry point totals separately', async () => {
      const { counts } = getEntryPoints(db, COMMIT_A);
      const expected = {
        prod: counts.prod,
        test: counts.test,
        text: `${counts.prod} ${counts.prod === 1 ? 'entry point' : 'entry points'}, ${counts.test} ${counts.test === 1 ? 'test entry' : 'test entries'}`,
      };
      expect((await call('list_entry_points')).entryPointTotals).toEqual(expected);
      // A kind filter narrows the rows, not the repository totals.
      expect((await call('list_entry_points', { kind: 'http_route' })).entryPointTotals).toEqual(expected);
      expect((await call('list_chokepoints')).entryPointTotals).toEqual(expected);
    });
  });

  describe('list_chokepoints (NFR-072)', () => {
    it('lists the chokepoint files from flow reach with the entry points they dominate', async () => {
      const r = await call('list_chokepoints');
      const files = listFlowReach(db, COMMIT_A).files.filter((f) => f.chokepointCount > 0);
      expect(r.total).toBe(files.length);
      expect(r.rows.map(({ entryPoints: _e, ...f }) => f)).toEqual(files);
      for (const row of r.rows) {
        const reach = getFlowReach(db, COMMIT_A, row.path);
        const dominated = [...reach.groups.flatMap((g) => g.entryPoints), ...reach.tests].filter((e) => e.chokepoint);
        expect(row.entryPoints).toEqual(dominated);
        expect(row.entryPoints.length).toBe(row.chokepointCount);
      }
      expect(r.rows.map((f) => f.path)).toEqual(['src/b.js']);
    });
  });

  describe('list_risks', () => {
    it('equals the key risks, filterable by level', async () => {
      const all = getReportRisks(db, COMMIT_A).risks;
      expect(all.length).toBeGreaterThan(0);
      const r = await call('list_risks');
      expect(r.rows).toEqual(all);
      const level = all[0].level;
      const filtered = await call('list_risks', { level });
      expect(filtered.rows).toEqual(all.filter((x) => x.level === level));
    });

    it('caps rows and reports truncated', async () => {
      const all = getReportRisks(db, COMMIT_A).risks;
      if (all.length < 2) return;
      const r = await call('list_risks', { limit: 1 });
      expect(r.rows).toEqual(all.slice(0, 1));
      expect(r.total).toBe(all.length);
      expect(r.truncated).toBe(true);
    });
  });

  describe('list_dependencies', () => {
    it('equals the Dependencies table, with filter and search', async () => {
      const r = await call('list_dependencies');
      expect(r.rows).toEqual(getDependencies(db, COMMIT_A).rows);
      expect(r.total).toBe(3);
      const vuln = await call('list_dependencies', { filter: 'vulnerable' });
      expect(vuln.rows.map((d) => d.package)).toEqual(['lodash']);
      const search = await call('list_dependencies', { search: 'pad' });
      expect(search.rows.map((d) => d.package)).toEqual(['left-pad']);
      const one = await call('list_dependencies', { limit: 1 });
      expect(one).toMatchObject({ total: 3, truncated: true });
    });

    it('gives both check counts: not checked for advisories and against the registry (DEPCK-004)', async () => {
      const r = await call('list_dependencies');
      expect(r).toMatchObject({ notChecked: 0, registryNotChecked: 1, registryNotCheckedDirect: 0 });
      expect(r.rows.find((d) => d.package === 'left-pad')).toMatchObject({ registryStatus: 'not_checked', latestVersion: null });
      const filtered = await call('list_dependencies', { filter: 'registry_not_checked' });
      expect(filtered.rows.map((d) => d.package)).toEqual(['left-pad']);
      expect(filtered).toMatchObject({ registryNotChecked: 1 });
    });

    it('returns secret findings masked exactly as the Secrets screen shows them', async () => {
      const r = await call('list_dependencies', { view: 'secrets' });
      expect(r.rows).toEqual(getSecretFindings(db, COMMIT_A).findings);
      expect(r.rows.map((f) => f.maskedPreview)).toEqual([SECRET_MASKED]);
      expect(r.total).toBe(1);
      expect(JSON.stringify(r)).not.toContain(SECRET_VALUE);
    });
  });

  describe('list_quality_findings', () => {
    it.each([
      ['duplication', (d) => getDuplication(d, COMMIT_A).clusters],
      ['dead_code', (d) => getDeadCode(d, COMMIT_A).findings],
      ['untested', (d) => getUntestedFiles(d, COMMIT_A).files],
    ])('%s equals the Code Quality tab', async (kind, screen) => {
      const r = await call('list_quality_findings', { kind });
      expect(r.rows).toEqual(screen(db));
      expect(r.total).toBe(r.rows.length);
    });

    it('dead_code lists every finding and adds the confident, possible-dynamic-use and test-only counts of the stat strip (DEADC-012)', async () => {
      const r = await call('list_quality_findings', { kind: 'dead_code' });
      const s = getQualityStats(db, COMMIT_A).deadCode;
      expect(r.rows).toEqual(getDeadCode(db, COMMIT_A).findings);
      expect(r.total).toBe(s.total);
      expect(r.confidentCount).toBe(s.count);
      expect(r.possibleDynamicUse).toBe(s.possibleDynamicUse);
      expect(r.testOnlyUse).toBe(s.testOnlyUse);
      expect(r.confidentCount).toBe(r.rows.filter((f) => !f.possibleDynamicUse && f.reason !== 'test_only_use').length);
    });

    it('todos equal the Docs & TODOs tab (ages aside, which follow the clock)', async () => {
      const r = await call('list_quality_findings', { kind: 'todos' });
      const screen = getDocsTodos(db, COMMIT_A).todos;
      const noAge = (rows) => rows.map(({ ageDays: _a, ...t }) => t);
      expect(noAge(r.rows)).toEqual(noAge(screen));
      expect(r.rows.map((t) => t.text)).toEqual(['split this']);
      expect(r.total).toBe(1);
    });

    it('duplication carries the query availability, completeness and definitions, so an empty list is never a clean zero (DUPACC-006)', async () => {
      const r = await call('list_quality_findings', { kind: 'duplication' });
      const q = getDuplication(db, COMMIT_A);
      expect(r.duplication).toEqual({
        available: q.available,
        algorithmVersion: q.algorithmVersion,
        status: q.status,
        incomplete: q.incomplete,
        reason: q.reason,
        capped: q.capped,
        definitions: q.definitions,
      });
    });

    it('requires a kind', async () => {
      const res = await callTool('list_quality_findings', {}, { db });
      expect(res).toMatchObject({ ok: false, error: { field: 'kind' } });
    });
  });
});
