// @vitest-environment happy-dom
// TREND-007 (epic 14 FR-091, FR-092, §6): Settings → Analysis is real. The
// "Auto re-analyse on branch switch" toggle and the git history range select
// read and save the persisted settings in main (the range is the one the
// pipeline applies on the next analysis), and the Analysis card carries no
// Prototype banner or sample languages.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import AnalysisOptions from '../../../src/renderer/components/settings/AnalysisOptions.vue';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function makeBridge({ auto = false, range = 'all', failSave = false, languages = null } = {}) {
  const saved = { auto, range };
  return {
    repo: { refresh: vi.fn(async () => ({ ok: true })), info: vi.fn(async () => null) },
    overview: {
      summary: vi.fn(async () => (languages ? { available: true, summary: { languages } } : null)),
    },
    settings: {
      exclusions: vi.fn(async () => null),
      onlineLookups: vi.fn(async () => true),
      secretScan: vi.fn(async () => true),
      autoReanalyse: vi.fn(async () => saved.auto),
      setAutoReanalyse: vi.fn(async (enabled) => {
        if (failSave) throw new Error('disk full');
        saved.auto = enabled;
        return enabled;
      }),
      historyRange: vi.fn(async () => saved.range),
      setHistoryRange: vi.fn(async (value) => {
        if (failSave) throw new Error('disk full');
        saved.range = value;
        return value;
      }),
    },
  };
}

let pinia;
let wrapper;

async function mountSettings() {
  useInsightStore().go('settings');
  wrapper = mount(SettingsView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  await flushPromises();
  return wrapper;
}

const analysis = (w) => w.find('[data-settings-analysis]');
const autoToggle = (w) => w.find('[data-auto-reanalyse-toggle]');
const rangeSelect = (w) => w.find('[data-history-range] select');

describe('Settings → Analysis (TREND-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  describe('Auto re-analyse on branch switch', () => {
    it('shows the toggle with its label, bound to the persisted setting', async () => {
      window.insight = makeBridge({ auto: true });
      const w = await mountSettings();
      expect(window.insight.settings.autoReanalyse).toHaveBeenCalled();
      const row = analysis(w).find('[data-auto-reanalyse]');
      expect(row.exists()).toBe(true);
      expect(row.text()).toContain('Auto re-analyse on branch switch');
      expect(autoToggle(w).attributes('role')).toBe('switch');
      expect(autoToggle(w).attributes('aria-checked')).toBe('true');
    });

    it('is off by default when no bridge answers', async () => {
      const w = await mountSettings();
      expect(autoToggle(w).attributes('aria-checked')).toBe('false');
    });

    it('clicking saves through setAutoReanalyse and a fresh mount reads it back', async () => {
      window.insight = makeBridge({ auto: false });
      let w = await mountSettings();
      await autoToggle(w).trigger('click');
      await flushPromises();
      expect(window.insight.settings.setAutoReanalyse).toHaveBeenCalledWith(true);
      expect(autoToggle(w).attributes('aria-checked')).toBe('true');
      w.unmount();
      wrapper = null;
      w = await mountSettings();
      expect(autoToggle(w).attributes('aria-checked')).toBe('true');
    });

    it('keeps the old value when the save fails', async () => {
      window.insight = makeBridge({ auto: false, failSave: true });
      const w = await mountSettings();
      await autoToggle(w).trigger('click');
      await flushPromises();
      expect(autoToggle(w).attributes('aria-checked')).toBe('false');
    });
  });

  describe('git history range', () => {
    it('lists the ranges and selects the persisted one', async () => {
      window.insight = makeBridge({ range: '12' });
      const w = await mountSettings();
      expect(window.insight.settings.historyRange).toHaveBeenCalled();
      const sel = rangeSelect(w);
      expect(sel.exists()).toBe(true);
      expect(sel.attributes('disabled')).toBeUndefined();
      expect(sel.findAll('option').map((o) => o.attributes('value'))).toEqual(['all', '24', '12', '6', '3']);
      expect(sel.findAll('option').map((o) => o.text())).toEqual(['All history', 'Last 2 years', 'Last 12 months', 'Last 6 months', 'Last 3 months']);
      expect(sel.element.value).toBe('12');
    });

    it('saves a new range through setHistoryRange (applied by the pipeline on the next analysis)', async () => {
      window.insight = makeBridge({ range: 'all' });
      let w = await mountSettings();
      await rangeSelect(w).setValue('6');
      await flushPromises();
      expect(window.insight.settings.setHistoryRange).toHaveBeenCalledWith('6');
      expect(analysis(w).find('[data-history-range]').text()).toMatch(/next analysis/i);
      w.unmount();
      wrapper = null;
      w = await mountSettings();
      expect(rangeSelect(w).element.value).toBe('6');
    });

    it('reverts the select when the save fails', async () => {
      window.insight = makeBridge({ range: 'all', failSave: true });
      const w = await mountSettings();
      await rangeSelect(w).setValue('3');
      await flushPromises();
      expect(rangeSelect(w).element.value).toBe('all');
    });
  });

  describe('Prototype banner and sample data', () => {
    it('the Analysis card has no Prototype banner and no prototype-only toggles', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      expect(analysis(w).find('.om-prototype-banner').exists()).toBe(false);
      expect(w.findAll('.om-prototype-banner')).toHaveLength(0);
      const view = fs.readFileSync(path.join(ROOT, 'src/renderer/views/SettingsView.vue'), 'utf8');
      expect(view).not.toMatch(/OmPrototypeBanner|SETTINGS_TOGGLES|SETTINGS_LANGS|\btBranch\b|\btHistory\b/);
    });

    it('has no Languages row: languages are per commit, on Repository Settings (REPSET-005)', async () => {
      window.insight = makeBridge({ languages: [{ language: 'javascript', loc: 900, share: 0.9 }] });
      const w = await mountSettings();
      expect(analysis(w).find('[data-languages]').exists()).toBe(false);
      expect(analysis(w).text()).not.toContain('Languages Detected');
    });
  });

  // REPSET-005 (epic 33 §3, §6): the card is "Defaults for new repositories".
  describe('Defaults for new repositories', () => {
    it('is titled "Defaults for new repositories", with the muted note, bound to settingsStore', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      expect(analysis(w).find('[data-defaults-title]').text()).toBe('Defaults for new repositories');
      const note = analysis(w).find('[data-defaults-note]');
      expect(note.text()).toBe('Each repository can change these in Repository Settings.');
      expect(note.attributes('style')).toContain('var(--om-text-muted)');
      const options = analysis(w).findComponent(AnalysisOptions);
      expect(options.exists()).toBe(true);
      expect(options.props('scope')).toBe('defaults');
    });

    it('has no repo link when no repository is open', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      expect(analysis(w).find('[data-defaults-repo-link]').exists()).toBe(false);
    });

    it('links to the open repo’s Repository Settings', async () => {
      window.insight = makeBridge();
      useRepoStore().repo = { path: 'C:/dev/jefffinance', repoId: 'rj', name: 'jefffinance', headSha: 'abc', branch: 'main' };
      const w = await mountSettings();
      const link = analysis(w).find('[data-defaults-repo-link]');
      expect(link.exists()).toBe(true);
      expect(link.text()).toBe('Change these for jefffinance in Repository Settings →');
      await link.trigger('click');
      expect(useInsightStore().scr).toBe('repo-settings');
    });

    it('no longer handles sfocus: the pipeline link opens Repository Settings instead', () => {
      const view = fs.readFileSync(path.join(ROOT, 'src/renderer/views/SettingsView.vue'), 'utf8');
      expect(view).not.toMatch(/sfocus/);
    });
  });
});
