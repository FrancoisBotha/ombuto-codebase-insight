// @vitest-environment happy-dom
// CMAP-004 (epic 26 FR-163): while a code map run is going the title-bar
// privacy badge shows the yellow "Guard bypassed · Code Map" chip, and only
// then (privacyModel.js), whatever the active provider is.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';
import { privacyBadge, CODEMAP_BYPASSED_LABEL } from '../../../src/renderer/lib/privacyModel.js';
import { providerIndicator } from '../../../src/renderer/lib/providerIndicatorModel.js';

describe('privacyBadge: code map run', () => {
  it('is yellow "Guard bypassed · Code Map" while a run is going', () => {
    const b = privacyBadge({ mode: 'local_embedded' }, { codemapRunning: true });
    expect(CODEMAP_BYPASSED_LABEL).toBe('Guard bypassed · Code Map');
    expect(b.state).toBe('guard_bypassed');
    expect(b.stateLabel).toBe('Guard bypassed · Code Map');
    expect(b.bypassed).toBe(true);
    expect(b.color).toMatch(/yellow/);
    expect(b.label).toBe('Local · Embedded');
  });

  it('is the normal badge when no run is going', () => {
    const b = privacyBadge({ mode: 'local_embedded' }, { codemapRunning: false });
    expect(b.state).toBe('local');
    expect(b.bypassed).toBe(false);
    expect(privacyBadge({ mode: 'local_embedded' }).bypassed).toBe(false);
  });

  it('wins over the plain "Guard bypassed" state of a CLI with bypass on', () => {
    const b = privacyBadge({ mode: 'local_cli', label: 'Local CLI · Claude Code', bypass: true }, { codemapRunning: true });
    expect(b.stateLabel).toBe('Guard bypassed · Code Map');
  });

  it('passes through the provider indicator', () => {
    const i = providerIndicator({ mode: 'openrouter' }, { codemapRunning: true });
    expect(i.bypassed).toBe(true);
    expect(i.guard.label).toBe('Guard bypassed · Code Map');
    expect(providerIndicator({ mode: 'openrouter' }).bypassed).toBe(false);
  });
});

describe('Title bar: Guard bypassed · Code Map', () => {
  let wrapper;
  let listeners;
  let status;
  beforeEach(() => {
    setActivePinia(createPinia());
    listeners = [];
    status = { ok: true, running: false, run: null };
    window.insight = {
      providers: {
        settings: vi.fn(async () => ({ activeProvider: 'embedded', ollama: {} })),
        privacyMode: vi.fn(async () => ({ mode: 'local_embedded', label: 'Local · Embedded', remote: false })),
        onPrivacyMode: vi.fn(() => () => {}),
      },
      codemap: {
        status: vi.fn(async () => status),
        onEvent: vi.fn((cb) => { listeners.push(cb); return () => {}; }),
      },
    };
  });
  afterEach(() => {
    wrapper?.unmount();
    delete window.insight;
  });
  const emit = (e) => listeners.forEach((l) => l(e));

  it('shows the chip only while a run is going', async () => {
    wrapper = mount(TitleBar, { global: { directives: { hover: {} } } });
    await flushPromises();
    expect(wrapper.find('[data-guard-bypassed]').exists()).toBe(false);
    emit({ type: 'started', run: { runId: 1, repoId: 'r1', state: 'running' } });
    await flushPromises();
    const chip = wrapper.find('[data-guard-bypassed]');
    expect(chip.exists()).toBe(true);
    expect(chip.text()).toBe('Guard bypassed · Code Map');
    expect(chip.attributes('style')).toMatch(/yellow/);
    emit({ type: 'cancelled', run: { runId: 1, repoId: 'r1', state: 'cancelled' } });
    await flushPromises();
    expect(wrapper.find('[data-guard-bypassed]').exists()).toBe(false);
  });

  it('shows the chip for a run already going when the window loads', async () => {
    status = { ok: true, running: true, run: { runId: 1, repoId: 'r1', state: 'running' } };
    wrapper = mount(TitleBar, { global: { directives: { hover: {} } } });
    await flushPromises();
    expect(wrapper.find('[data-guard-bypassed]').text()).toBe('Guard bypassed · Code Map');
  });
});
