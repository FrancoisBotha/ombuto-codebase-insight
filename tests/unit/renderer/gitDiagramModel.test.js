// CDIAG-010 (epic 17 FR-115, NFR-032): the git graph renderer's view model.
// buildGitView lays the diagram's commits out in lanes (the Commit History
// lane layout, src/shared/history/gitGraph.js) and draws branches and merges;
// the commit-count choices never go past the documented cap,
// GIT_GRAPH_MAX_COMMITS.
import { describe, it, expect } from 'vitest';
import { buildGitView, gitCountChoices, GIT_ROW_HEIGHT } from '../../../src/renderer/lib/gitDiagramModel.js';
import { GIT_GRAPH_MAX_COMMITS, DEFAULT_GIT_COMMITS } from '../../../src/shared/diagrams/diagramModel.js';
import { gitGraphModel, hostileGitGraphModel } from '../../fixtures/diagrams/models.js';

describe('git graph view', () => {
  it('one row per commit, newest first, each with a node', () => {
    const m = gitGraphModel();
    const v = buildGitView(m, null);
    expect(v.rows.map((r) => r.sha)).toEqual(m.commits.map((c) => c.sha));
    expect(v.rows[0].short).toBe(m.commits[0].shortSha);
    expect(v.rows[0].subject).toBe(m.commits[0].subject);
    expect(v.rows[0].author).toBe('Ada');
    expect(v.circles.filter((c) => !c.ring)).toHaveLength(m.commits.length);
    expect(v.height).toBe(m.commits.length * GIT_ROW_HEIGHT);
  });

  it('shows branches in separate lanes and merges as hollow nodes', () => {
    const v = buildGitView(gitGraphModel(), null);
    expect(v.laneCount).toBeGreaterThanOrEqual(2);
    const merge = v.rows.find((r) => r.isMerge);
    expect(merge.sha.startsWith('eeeeeee')).toBe(true);
    const node = v.circles.find((c) => !c.ring && c.sha === merge.sha);
    expect(node.merge).toBe(true);
    // forks and merges are drawn as curves between lanes
    expect(v.curves.length).toBeGreaterThan(0);
    expect(v.stats).toEqual({ commits: 7, merges: 1, branches: 2 });
  });

  it('labels branch tips with their refs', () => {
    const v = buildGitView(gitGraphModel(), null);
    expect(v.rows[0].refs).toEqual(['main']);
    expect(v.rows[0].isTip).toBe(true);
    const hotfix = v.rows.find((r) => r.sha.startsWith('ddddddd'));
    expect(hotfix.isTip).toBe(true);
    expect(v.rows.find((r) => r.sha.startsWith('bbbbbbb')).isTip).toBe(false);
  });

  it('rings the selected commit', () => {
    const m = gitGraphModel();
    const v = buildGitView(m, m.commits[2].sha);
    expect(v.circles.filter((c) => c.ring).map((c) => c.sha)).toEqual([m.commits[2].sha]);
    expect(v.rows[2].selected).toBe(true);
  });

  it('copes with no commits and hostile text', () => {
    expect(buildGitView(null, null)).toMatchObject({ rows: [], circles: [], stats: { commits: 0, merges: 0, branches: 0 } });
    const v = buildGitView(hostileGitGraphModel(), null);
    for (const r of v.rows) {
      expect(r.subject).not.toMatch(/[\r\n]/);
      for (const ref of r.refs) expect(ref).not.toMatch(/[\r\n]/);
    }
  });
});

describe('commit count choices (documented cap)', () => {
  it('offers counts up to GIT_GRAPH_MAX_COMMITS, including the default', () => {
    const c = gitCountChoices();
    expect(Math.max(...c)).toBe(GIT_GRAPH_MAX_COMMITS);
    expect(c).toContain(DEFAULT_GIT_COMMITS);
    expect(c.every((n) => n >= 1 && n <= GIT_GRAPH_MAX_COMMITS)).toBe(true);
    expect([...c].sort((a, b) => a - b)).toEqual(c);
  });
});
