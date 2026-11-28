// DUPACC-006: the Share Report model carries duplication by the verified
// query contract (availability, completeness, version, test scope and the
// same coverage numbers as Code Quality) and a trend's comparability
// boundary when the previous snapshot was scored with another methodology.
import { describe, it, expect, afterEach } from 'vitest';
import { buildReportModel } from '../../../../src/main/report/reportModel.js';
import { getDuplicationCoverage } from '../../../../src/main/queries/duplicationQueries.js';
import { REPORT_SECTION_KEYS } from '../../../../src/shared/report/reportSections.js';
import { WEIGHTS_VERSION } from '../../../../src/shared/report/healthScore.js';
import { buildReportFixture, CURRENT } from './reportFixture.js';

describe('report model · verified duplication (DUPACC-006)', () => {
  let fx;
  afterEach(() => fx?.cleanup());
  const build = async (fixtureOpts = {}) => {
    fx = await buildReportFixture(fixtureOpts);
    return buildReportModel(fx.db, CURRENT, { sections: [...REPORT_SECTION_KEYS], repoName: 'fixture-repo' });
  };

  it('quality.duplication agrees with the Code Quality coverage and says whether it is available', async () => {
    const q = (await build()).sections.quality;
    const cov = getDuplicationCoverage(fx.db, CURRENT);
    expect(q.duplication).toEqual({
      available: cov.available,
      incomplete: cov.incomplete,
      reason: cov.reason,
      candidates: cov.candidates,
      skipped: cov.skipped,
      algorithmVersion: cov.algorithmVersion,
      includesTests: true,
      clusters: cov.clusters,
      instances: cov.instances,
      duplicatedLines: cov.duplicatedLines,
      totalLines: cov.totalLines,
      share: cov.share,
    });
  });

  it('without a current verified analysis (legacy), duplication is unavailable, not a clean zero', async () => {
    expect((await build()).sections.quality.duplication.available).toBe(true);
    fx.db.prepare("UPDATE metric_duplication_analysis SET algorithm_version = 'legacy' WHERE commit_sha = ?").run(CURRENT);
    const q = buildReportModel(fx.db, CURRENT, { sections: ['quality'], repoName: 'fixture-repo' }).sections.quality;
    expect(q.duplication).toMatchObject({ available: false, reason: 'reanalysis_required', algorithmVersion: null });
  });

  it('a trend against a snapshot scored with the same formula is comparable', async () => {
    const t = (await build()).sections.trend;
    expect(t.comparability).toMatchObject({ comparable: true, boundaries: [] });
    expect(t.health.delta).not.toBeNull();
  });

  it('a trend against a snapshot scored with another formula shows the boundary, not a delta', async () => {
    const t = (await build({ previousWeightsVersion: 'v1' })).sections.trend;
    expect(t.comparability.comparable).toBe(false);
    expect(t.comparability.boundaries[0]).toMatchObject({ kind: 'weights', previous: 'v1', current: WEIGHTS_VERSION });
    expect(t.health).toMatchObject({ delta: null, direction: null, comparable: false });
  });
});
