// @vitest-environment happy-dom
// SECRT-002 (epic 9 FR-060): Settings → Analysis "Secret scan" row reads and
// writes the real setting in main (settings.secretScan / setSecretScan), on by
// default, with no inline Prototype tag and no hardcoded pattern count.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

function makeBridge(initial = true, { failSave = false } = {}) {
  let value = initial;
  return {
    repo: { refresh: vi.fn(async () => ({ ok: true })), info: vi.fn(async () => null) },
    settings: {
      exclusions: vi.fn(async () => null),
      setExclusions: vi.fn(async (patterns) => ({ ok: true, patterns, pending: false })),
      onlineLookups: vi.fn(async () => true),
      setOnlineLookups: vi.fn(async (enabled) => enabled),
      secretScan: vi.fn(async () => value),
      setSecretScan: vi.fn(async (enabled) => {
        if (failSave) throw new Error('disk full');
        value = enabled;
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

const row = (w) => w.find('[data-secret-scan]');
const toggle = (w) => w.find('[data-secret-scan-toggle]');

describe('Settings → Analysis → Secret scan (SECRT-002)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('loads the setting from main into the Analysis section toggle', async () => {
    window.insight = makeBridge(false);
    const w = await mountSettings();
    expect(window.insight.settings.secretScan).toHaveBeenCalled();
    expect(w.find('[data-settings-analysis]').find('[data-secret-scan]').exists()).toBe(true);
    expect(toggle(w).attributes('role')).toBe('switch');
    expect(toggle(w).attributes('aria-checked')).toBe('false');
  });

  it('defaults to on when no bridge answers', async () => {
    const w = await mountSettings();
    expect(toggle(w).attributes('aria-checked')).toBe('true');
  });

  it('clicking the toggle saves through setSecretScan', async () => {
    window.insight = makeBridge(true);
    const w = await mountSettings();
    await toggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setSecretScan).toHaveBeenCalledWith(false);
    expect(toggle(w).attributes('aria-checked')).toBe('false');
    await toggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setSecretScan).toHaveBeenLastCalledWith(true);
    expect(toggle(w).attributes('aria-checked')).toBe('true');
  });

  it('a fresh mount (app restart) reads the saved value back from main', async () => {
    window.insight = makeBridge(true);
    let w = await mountSettings();
    await toggle(w).trigger('click');
    await flushPromises();
    w.unmount();
    wrapper = null;
    w = await mountSettings();
    expect(toggle(w).attributes('aria-checked')).toBe('false');
  });

  it('keeps the old value when the save fails', async () => {
    window.insight = makeBridge(true, { failSave: true });
    const w = await mountSettings();
    await toggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setSecretScan).toHaveBeenCalledWith(false);
    expect(toggle(w).attributes('aria-checked')).toBe('true');
  });

  it('has no inline Prototype tag and no hardcoded pattern count', async () => {
    window.insight = makeBridge(true);
    const w = await mountSettings();
    expect(row(w).find('[data-prototype-tag]').exists()).toBe(false);
    expect(row(w).text()).not.toMatch(/PROTOTYPE/i);
    expect(row(w).text()).not.toMatch(/\d+\s+patterns/);
    expect(row(w).text()).toContain('Scan for secrets');
  });
});
