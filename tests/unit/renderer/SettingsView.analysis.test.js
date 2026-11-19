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

    it('lists the open commit’s detected languages instead of sample ones', async () => {
      window.insight = makeBridge({ languages: [{ language: 'javascript', loc: 900, share: 0.9 }, { language: 'sql', loc: 100, share: 0.1 }] });
      const w = await mountSettings();
      const langs = analysis(w).find('[data-languages]');
      expect(langs.findAll('[data-language]')).toHaveLength(2);
      expect(langs.text()).toContain('JavaScript');
      expect(langs.text()).not.toMatch(/TypeScript|Python/);
    });

    it('says so when no repository has been analysed', async () => {
      window.insight = makeBridge();
      const w = await mountSettings();
      const langs = analysis(w).find('[data-languages]');
      expect(langs.findAll('[data-language]')).toHaveLength(0);
      expect(langs.text()).toMatch(/Open and analyse a repository/);
    });
  });
});
