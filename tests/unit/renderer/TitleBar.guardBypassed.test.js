// @vitest-environment happy-dom
// LCLI-007 (epic 13 FR-084): the title-bar badge shows "Local CLI · <name>"
// for an active CLI and a yellow "Guard bypassed" chip while bypass is on,
// following main's privacy mode events.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import TitleBar from '../../../src/renderer/components/shell/TitleBar.vue';

let pinia;
let wrapper;

const CLI = { mode: 'local_cli', label: 'Local CLI · Codex', remote: true, provider: 'cli:codex', model: 'Codex', bypass: false };

function makeBridge(initial) {
  let listeners = [];
  const b = {
    emit: (m) => listeners.forEach((l) => l(m)),
    providers: {
      settings: vi.fn(async () => ({ activeProvider: 'cli:codex', badge: 'Local CLI · Codex', ollama: {}, cpuOnly: false })),
      privacyMode: vi.fn(async () => initial),
      onPrivacyMode: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
  };
  window.insight = b;
  return b;
}

async function mountTitleBar() {
  wrapper = mount(TitleBar, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}

describe('Title bar: Local CLI and Guard bypassed (LCLI-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('shows "Local CLI · <name>" with no bypass chip while guarded', async () => {
    makeBridge(CLI);
    await mountTitleBar();
    expect(wrapper.find('[data-privacy-badge]').text()).toBe('Local CLI · Codex');
    expect(wrapper.find('[data-privacy-mode]').attributes('data-guard-state')).toBe('guarded');
    expect(wrapper.find('[data-guard-bypassed]').exists()).toBe(false);
  });

  it('shows a yellow "Guard bypassed" chip while bypass is on, and drops it when it goes off', async () => {
    const b = makeBridge({ ...CLI, bypass: true });
    await mountTitleBar();
    const chip = wrapper.find('[data-guard-bypassed]');
    expect(chip.exists()).toBe(true);
    expect(chip.text()).toBe('Guard bypassed');
    expect(chip.attributes('style')).toMatch(/yellow/);
    expect(wrapper.find('[data-privacy-mode]').attributes('data-guard-state')).toBe('guard_bypassed');
    expect(wrapper.find('[data-privacy-badge]').text()).toBe('Local CLI · Codex');
    b.emit({ ...CLI, bypass: false });
    await flushPromises();
    expect(wrapper.find('[data-guard-bypassed]').exists()).toBe(false);
  });
});
