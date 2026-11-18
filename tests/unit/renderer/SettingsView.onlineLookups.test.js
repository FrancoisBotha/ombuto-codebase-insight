// @vitest-environment happy-dom
// DEPHL-003 (epic 8 FR-054): Settings → Analysis has a real "Online dependency
// lookups" toggle backed by main's settings store (settings.onlineLookups /
// setOnlineLookups), shows the privacy note only while lookups are on, keeps
// an inline "Prototype" tag on the secret-scan row (Epic 9), and keeps the
// section-level Prototype banner while other Analysis toggles are still mock.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const NOTE = 'Package names and versions are checked online';

function makeBridge(initial = true) {
  let value = initial;
  return {
    repo: { refresh: vi.fn(async () => ({ ok: true })), info: vi.fn(async () => null) },
    settings: {
      exclusions: vi.fn(async () => null),
      setExclusions: vi.fn(async (patterns) => ({ ok: true, patterns, pending: false })),
      onlineLookups: vi.fn(async () => value),
      setOnlineLookups: vi.fn(async (enabled) => {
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

const row = (w) => w.find('[data-online-lookups]');
const toggle = (w) => w.find('[data-online-lookups-toggle]');
const note = (w) => w.find('[data-online-lookups-note]');

describe('Settings → Analysis → Online dependency lookups (DEPHL-003)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('shows the toggle row in the Analysis section, loaded from main', async () => {
    window.insight = makeBridge(true);
    const w = await mountSettings();
    expect(window.insight.settings.onlineLookups).toHaveBeenCalled();
    expect(row(w).exists()).toBe(true);
    expect(row(w).text()).toContain('Online dependency lookups');
    expect(w.find('[data-settings-analysis]').find('[data-online-lookups]').exists()).toBe(true);
    expect(toggle(w).attributes('aria-checked')).toBe('true');
  });

  it('shows the privacy note when lookups are on', async () => {
    window.insight = makeBridge(true);
    const w = await mountSettings();
    expect(note(w).exists()).toBe(true);
    expect(note(w).text()).toContain(NOTE);
  });

  it('hides the privacy note when lookups are off', async () => {
    window.insight = makeBridge(false);
    const w = await mountSettings();
    expect(toggle(w).attributes('aria-checked')).toBe('false');
    expect(note(w).exists()).toBe(false);
    expect(w.text()).not.toContain(NOTE);
  });

  it('clicking the toggle saves through setOnlineLookups and updates the note', async () => {
    window.insight = makeBridge(true);
    const w = await mountSettings();
    await toggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setOnlineLookups).toHaveBeenCalledWith(false);
    expect(toggle(w).attributes('aria-checked')).toBe('false');
    expect(note(w).exists()).toBe(false);
    await toggle(w).trigger('click');
    await flushPromises();
    expect(window.insight.settings.setOnlineLookups).toHaveBeenLastCalledWith(true);
    expect(note(w).text()).toContain(NOTE);
  });

  it('a fresh mount (app restart) reads the saved value back from main', async () => {
    const bridge = makeBridge(true);
    window.insight = bridge;
    let w = await mountSettings();
    await toggle(w).trigger('click');
    await flushPromises();
    w.unmount();
    wrapper = null;
    w = await mountSettings();
    expect(toggle(w).attributes('aria-checked')).toBe('false');
    expect(note(w).exists()).toBe(false);
  });

  it('defaults to on when no bridge answers', async () => {
    const w = await mountSettings();
    expect(toggle(w).attributes('aria-checked')).toBe('true');
    expect(note(w).exists()).toBe(true);
  });

  it('keeps an inline "Prototype" tag on the secret-scan row only', async () => {
    window.insight = makeBridge(true);
    const w = await mountSettings();
    const secrets = w.find('[data-secret-scan]');
    expect(secrets.exists()).toBe(true);
    expect(secrets.find('[data-prototype-tag]').text()).toMatch(/Prototype/i);
    expect(row(w).find('[data-prototype-tag]').exists()).toBe(false);
  });

  it('keeps the section-level Prototype banner while other Analysis toggles are still mock', async () => {
    window.insight = makeBridge(true);
    const w = await mountSettings();
    expect(w.find('[data-settings-analysis]').text()).toContain('Prototype — this screen shows sample data');
  });
});
