// Pure view-model for the Overview screen (epic 5 FR-030, FR-031, FR-033).
import { describe, it, expect } from 'vitest';
import {
  NOT_ANALYSED,
  formatRepoAge,
  languageSegments,
  groupSmallLanguages,
  summaryCells,
  subscoreRows,
  scoreTooltip,
  riskLink,
  riskCounts,
  signalsReady,
  splitPath,
} from '../../../src/renderer/lib/overviewModel.js';

const DAY = 86_400;

describe('overviewModel', () => {
  it('formats the repository age as years and months, months, or days', () => {
    expect(formatRepoAge(null)).toBeNull();
    expect(formatRepoAge(12)).toBe('12d');
    expect(formatRepoAge(95)).toBe('3m');
    expect(formatRepoAge(365 * 4 + 62)).toBe('4y 2m');
    expect(formatRepoAge(366)).toBe('1y');
  });

  it('turns languages into bar segments with percentages and colours', () => {
    const segs = languageSegments([
      { language: 'javascript', loc: 750, share: 0.75 },
      { language: 'sql', loc: 250, share: 0.25 },
    ]);
    expect(segs.map((s) => s.pct)).toEqual(['75%', '25%']);
    expect(segs[0].name).toBe('JavaScript');
    expect(segs.every((s) => typeof s.c === 'string' && s.c.length > 0)).toBe(true);
    expect(languageSegments(null)).toEqual([]);
  });

  describe('groupSmallLanguages (OVHS-009)', () => {
    const lang = (language, share) => ({ language, loc: Math.round(share * 10000), share });

    it('merges languages under 1% into one grey Other entry, last, with a tooltip', () => {
      const segs = languageSegments([
        lang('javascript', 0.9), lang('sql', 0.08), lang('typescript', 0.005), lang('cmake', 0.004), lang('nix', 0.011 - 0.0006),
      ]);
      const out = groupSmallLanguages(segs);
      expect(segs.map((s) => s.pct)).toEqual(['90%', '8%', '0.5%', '0.4%', '1%']);
      // visible languages keep their colours and order; Other is last
      expect(out.slice(0, 3)).toEqual([segs[0], segs[1], segs[4]]);
      expect(out).toHaveLength(4);
      const other = out[3];
      expect(other.name).toBe('Other');
      expect(other.pct).toBe('0.9%');
      expect(other.w).toBe('0.9%');
      expect(other.c).toBe('var(--om-gray-400)');
      expect(other.title).toBe(`${segs[2].name} 0.5%, ${segs[3].name} 0.4%`);
      expect(other.key).toBe('__other__');
    });

    it('adds no Other entry when no language is below 1%', () => {
      const segs = languageSegments([lang('javascript', 0.75), lang('sql', 0.25)]);
      expect(groupSmallLanguages(segs)).toEqual(segs);
    });

    it('lists every language as today when all are below 1%', () => {
      const segs = languageSegments([lang('javascript', 0.009), lang('sql', 0.005)]);
      expect(groupSmallLanguages(segs)).toEqual(segs);
    });

    it('keeps a language at exactly 1.0%', () => {
      const segs = languageSegments([lang('javascript', 0.985), lang('sql', 0.01), lang('nix', 0.005)]);
      const out = groupSmallLanguages(segs);
      expect(out.map((s) => s.name)).toEqual(['JavaScript', 'SQL', 'Other']);
      expect(out[1].pct).toBe('1%');
      expect(out[2].pct).toBe('0.5%');
      expect(out[2].title).toBe(`${segs[2].name} 0.5%`);
    });

    it('leaves languageSegments itself listing every language (Repository Settings)', () => {
      const segs = languageSegments([lang('javascript', 0.995), lang('sql', 0.005)]);
      expect(segs.map((s) => s.name)).toEqual(['JavaScript', 'SQL']);
      expect(groupSmallLanguages([])).toEqual([]);
      expect(groupSmallLanguages(null)).toEqual([]);
    });
  });

  it('builds the summary cells from real data with Coverage and Cycles not analysed', () => {
    const cells = summaryCells({
      files: 612, loc: 48212, languages: [], contributors: 23, activeContributors: 7, commits: 8412,
      firstCommitAt: Date.UTC(2022, 7, 10) / 1000, headCommittedAt: Date.UTC(2026, 9, 24) / 1000, ageDays: 1536,
    });
    const by = Object.fromEntries(cells.map((c) => [c.k, c]));
    expect(cells.map((c) => c.k)).toEqual(['Lines', 'Contributors', 'Machine-authored', 'Age', 'Commits', 'Test to source file ratio', 'Cycles']);
    expect(by.Lines.v).toBe((48212).toLocaleString());
    expect(by.Lines.sub).toContain('612 files');
    expect(by.Contributors.v).toBe('23');
    expect(by.Contributors.sub).toContain('7 active');
    expect(by.Age.v).toBe('4y 2m');
    expect(by.Age.sub).toMatch(/since Aug 2022/);
    expect(by.Commits.v).toBe((8412).toLocaleString());
    expect(by['Test to source file ratio'].v).toBe(NOT_ANALYSED);
    expect(by.Cycles.v).toBe(NOT_ANALYSED);
  });

  it('shows the real Coverage measure (test:source ratio, untested files) when the summary carries it (CQUAL-008)', () => {
    const cells = summaryCells({ files: 10, loc: 100, commits: 0, coverage: { testFiles: 41, sourceFiles: 100, untestedFiles: 37, testToSourceRatio: 0.41 } });
    const cov = cells.find((c) => c.k === 'Test to source file ratio');
    expect(cov.na).toBeFalsy();
    expect(cov.v).toBe('0.41');
    expect(cov.sub).toBe('37 without a mapped test');
    const one = summaryCells({ coverage: { testFiles: 1, sourceFiles: 2, untestedFiles: 1, testToSourceRatio: 0.5 } }).find((c) => c.k === 'Test to source file ratio');
    expect(one.sub).toBe('1 without a mapped test');
    for (const coverage of [null, { testFiles: 0, sourceFiles: 0, untestedFiles: 0, testToSourceRatio: null }, { testFiles: null, sourceFiles: null, untestedFiles: null, testToSourceRatio: null }]) {
      expect(summaryCells({ coverage }).find((c) => c.k === 'Test to source file ratio')).toMatchObject({ v: NOT_ANALYSED, na: true });
    }
  });

  it('deep-links quality risks to the Code Quality tab (CQUAL-008)', () => {
    expect(riskLink({ category: 'quality', title: 'Untested hotspot: src/a.js', targetKind: 'file', targetRef: 'src/a.js' }))
      .toEqual({ id: 'quality', extra: { qtab: 'tests', sel: 'src/a.js' } });
    expect(riskLink({ category: 'quality', title: '40 duplicated lines in src/b.js', targetKind: 'file', targetRef: 'src/b.js' }))
      .toEqual({ id: 'quality', extra: { qtab: 'dup', sel: 'src/b.js' } });
  });

  it('shows history cells as unavailable when there is no git history', () => {
    const cells = summaryCells({
      files: 3, loc: 30, languages: [], contributors: 0, activeContributors: 0, commits: 0,
      firstCommitAt: null, headCommittedAt: null, ageDays: null,
    });
    const by = Object.fromEntries(cells.map((c) => [c.k, c]));
    for (const k of ['Contributors', 'Age', 'Commits']) {
      expect(by[k].v).toBe('—');
      expect(by[k].sub).toBe('History unavailable');
    }
  });

  it('maps sub-scores to bars and labels not-analysed ones', () => {
    const rows = subscoreRows([
      { key: 'maintainability', label: 'Maintainability', status: 'analysed', score: 72.4, tone: 'green' },
      { key: 'knowledge', label: 'Knowledge spread', status: 'analysed', score: 50, tone: 'red' },
      { key: 'coverage', label: 'Test coverage', status: 'not_analysed', score: null, tone: 'neutral' },
    ]);
    expect(rows[0]).toMatchObject({ label: 'Maintainability', analysed: true, v: '72', w: '72.4%' });
    expect(rows[1].fg).toBe('var(--om-danger)');
    expect(rows[2]).toMatchObject({ analysed: false, v: NOT_ANALYSED, w: '0%' });
  });

  it('links the dependency sub-score to the Dependencies screen, and shows it Not analysed when nothing was checked (DEPHL-007)', () => {
    const [deps, other, unchecked] = subscoreRows([
      { key: 'dependencies', label: 'Dependencies', status: 'analysed', score: 81.2, tone: 'green' },
      { key: 'quality', label: 'Quality', status: 'analysed', score: 70, tone: 'yellow' },
      { key: 'dependencies', label: 'Dependencies', status: 'not_analysed', score: null, tone: 'neutral' },
    ]);
    expect(deps).toMatchObject({ analysed: true, v: '81', link: { id: 'deps', extra: { depFilter: 'all', depQ: '' } } });
    expect(other.link).toBeNull();
    expect(unchecked).toMatchObject({ analysed: false, v: NOT_ANALYSED, w: '0%' });
    expect(unchecked.v).not.toBe('100');
    expect(unchecked.link).toEqual({ id: 'deps', extra: { depFilter: 'all', depQ: '' } });
  });

  it('deep-links dependency risks to Dependencies, filtered to the package and the risk kind (DEPHL-007)', () => {
    const pkg = (title, targetRef) => riskLink({ category: 'dependency', title, targetKind: 'package', targetRef });
    expect(pkg('Vulnerable dependency: lodash@4.17.20', 'lodash@4.17.20'))
      .toEqual({ id: 'deps', extra: { depQ: 'lodash', depFilter: 'vuln' } });
    expect(pkg('Deprecated dependency: @scope/req@2.0.0', '@scope/req@2.0.0'))
      .toEqual({ id: 'deps', extra: { depQ: '@scope/req', depFilter: 'deprecated' } });
    expect(pkg('Copyleft licence: gpl-thing@1.2.3', 'gpl-thing@1.2.3'))
      .toEqual({ id: 'deps', extra: { depQ: 'gpl-thing', depFilter: 'license' } });
  });

  it("links the secret sub-score to the Dependencies screen's Secrets tab, Not analysed (not 100) when the scan was off (SECRT-004)", () => {
    const [secrets, off] = subscoreRows([
      { key: 'secrets', label: 'Secrets', status: 'analysed', score: 50, tone: 'red' },
      { key: 'secrets', label: 'Secrets', status: 'not_analysed', score: null, tone: 'neutral' },
    ]);
    expect(secrets).toMatchObject({ analysed: true, v: '50', link: { id: 'deps', extra: { depTab: 'secrets' } } });
    expect(off).toMatchObject({ analysed: false, v: NOT_ANALYSED, w: '0%' });
    expect(off.v).not.toBe('100');
    expect(off.link).toEqual({ id: 'deps', extra: { depTab: 'secrets' } });
  });

  it("deep-links secret risks to the Dependencies screen's Secrets tab with the finding selected (SECRT-004)", () => {
    expect(riskLink({ category: 'secret', severity: 'critical', title: 'Committed AWS access key ID: src/app.js:1', targetKind: 'secret', targetRef: '17' }))
      .toEqual({ id: 'deps', extra: { depTab: 'secrets', secretSel: '17' } });
  });

  it('labels the score tooltip as provisional with its weights_version', () => {
    expect(scoreTooltip({ provisional: true, weightsVersion: 'provisional-1' })).toMatch(/provisional/i);
    expect(scoreTooltip({ provisional: true, weightsVersion: 'provisional-1' })).toContain('provisional-1');
    expect(scoreTooltip({ provisional: false, weightsVersion: 'v2' })).toContain('v2');
  });

  it('deep-links file risks to Hotspots or Files with the path', () => {
    expect(riskLink({ category: 'ownership', targetKind: 'file', targetRef: 'src/a.js' }))
      .toEqual({ id: 'hotspots', extra: { sel: 'src/a.js', metric: 'own', explain: 'idle' } });
    expect(riskLink({ category: 'complexity', targetKind: 'file', targetRef: 'src/b.js' }))
      .toEqual({ id: 'file', extra: { fsel: 'src/b.js', sel: 'src/b.js', ftab: 'metrics' } });
    expect(riskLink({ category: 'other', targetKind: 'file', targetRef: 'src/c.js' }))
      .toEqual({ id: 'hotspots', extra: { sel: 'src/c.js', explain: 'idle' } });
    expect(riskLink({ category: 'cycle', targetKind: 'module', targetRef: 'billing' }))
      .toEqual({ id: 'architecture', extra: { node: 'billing', arch: 'module' } });
    expect(riskLink({ category: 'vuln', targetKind: 'package', targetRef: 'left-pad' }))
      .toEqual({ id: 'deps', extra: { depQ: 'left-pad' } });
  });

  it('counts risks per shared severity level', () => {
    expect(riskCounts([{ level: 'critical' }, { level: 'warning' }, { level: 'warning' }, { level: 'info' }]))
      .toBe('1 critical · 2 warning · 1 info');
    expect(riskCounts([])).toBe('0 critical · 0 warning · 0 info');
  });

  it('counts signals ready from the run model while stages are running', () => {
    const run = {
      status: 'running',
      stages: [{ status: 'done' }, { status: 'skipped' }, { status: 'running' }, { status: 'pending' }],
    };
    expect(signalsReady(run)).toEqual({ running: true, ready: 2, total: 4 });
    expect(signalsReady({ status: 'done', stages: [{ status: 'done' }] })).toEqual({ running: false, ready: 1, total: 1 });
    expect(signalsReady(null)).toEqual({ running: false, ready: 0, total: 0 });
  });

  it('splits a path into name and folder', () => {
    expect(splitPath('src/core/engine.js')).toEqual({ name: 'engine.js', dir: 'src/core' });
    expect(splitPath('README.md')).toEqual({ name: 'README.md', dir: '' });
  });

  it('handles a day count used by firstCommitAt', () => {
    expect(formatRepoAge((Date.UTC(2026, 0, 1) - Date.UTC(2025, 0, 1)) / 1000 / DAY)).toBe('1y');
  });
});
