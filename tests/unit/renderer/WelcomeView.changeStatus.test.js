// @vitest-environment happy-dom
// Welcome recent rows show what changed at the last analysis (epic 14 FR-090,
// TREND-006), from the trends:change-summary IPC query per recent repo.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import WelcomeView from '../../../src/renderer/views/WelcomeView.vue';

const NOW_S = Math.floor(Date.now() / 1000);
const RECENTS = [
  { repoId: 'ra', path: 'C:\\dev\\alpha', displayName: 'alpha', lastOpenedAt: NOW_S - 60, lastAnalysedAt: NOW_S - 3600 },
  { repoId: 'rb', path: 'C:\\dev\\beta', displayName: 'beta', lastOpenedAt: NOW_S - 600, lastAnalysedAt: NOW_S - 86400 },
  { repoId: 'rg', path: 'C:\\dev\\gamma', displayName: 'gamma', lastOpenedAt: NOW_S - 6000, lastAnalysedAt: NOW_S - 6000 },
];
const counts = (o = {}) => ({ critical: 0, warning: 0, info: 0, total: 0, ...o });
const summary = (label, newRisks) => ({
  commitSha: 'x', analysedAt: NOW_S, hasTrend: label !== null, previous: null, healthScore: 70, healthDelta: label === null ? null : -2,
  newRisks: counts(newRisks), resolvedRisks: counts(), label,
});
// alpha: a new critical; beta: nothing new; gamma: first analysis (no label).
const SUMMARIES = { ra: summary('1 new critical', { critical: 1, total: 1 }), rb: summary('No new risks'), rg: summary(null) };

beforeEach(() => {
  setActivePinia(createPinia());
  window.insight = {
    git: { check: vi.fn(async () => ({ available: true, version: '2.52.0', raw: '', message: null })) },
    repo: {
      score: vi.fn(async () => null),
      changeSummary: vi.fn(async (repoId) => SUMMARIES[repoId] ?? null),
    },
    recents: { list: vi.fn(async () => RECENTS), remove: vi.fn() },
  };
});
afterEach(() => {
  delete window.insight;
});

const row = (w, name) => w.findAll('[data-recent]').find((r) => r.text().includes(name));

describe('Welcome change status (TREND-006)', () => {
  it('shows what changed at the last analysis on each recent row', async () => {
    const w = mount(WelcomeView, { global: { directives: { hover: {} } } });
    await flushPromises();
    expect(window.insight.repo.changeSummary).toHaveBeenCalledWith('ra');
    const alpha = row(w, 'alpha').find('[data-change-status]');
    expect(alpha.text()).toBe('1 new critical');
    expect(alpha.attributes('data-tone')).toBe('red');
    const beta = row(w, 'beta').find('[data-change-status]');
    expect(beta.text()).toBe('No new risks');
    expect(beta.attributes('data-tone')).toBe('green');
    // A first analysis has nothing to compare with.
    expect(row(w, 'gamma').find('[data-change-status]').exists()).toBe(false);
    w.unmount();
  });
});
