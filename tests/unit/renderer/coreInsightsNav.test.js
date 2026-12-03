// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest';
import { mount, shallowMount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import App from '../../../src/renderer/App.vue';
import AppSidebar from '../../../src/renderer/components/shell/AppSidebar.vue';
import { NAV } from '../../../src/renderer/lib/constants.js';
import { palItems } from '../../../src/renderer/lib/palette.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

// CORNAV-003: the Codebase group (g 'b': Commit History, Files) follows Core Insights.
// EGRS-005: Security (SECF-011) moves into the Security group (g 'x') and External
// Service Calls joins it. Both sit after the ⌘1–⌘9 range in NAV.
const ids = ['overview', 'inventory', 'hotspots', 'codemap', 'history', 'file', 'architecture', 'complexity', 'quality', 'deps', 'security', 'external', 'ask', 'diagrams', 'report', 'indexing'];
const groups = ['c', 'c', 'c', 'c', 'b', 'b', 'a', 'a', 'a', 'a', 'x', 'x', 'u', 'u', 's', 'r'];
// PIPE-009: Analysis Pipeline (g 'r') renders in the Repository block, only with a repo open.
// The sidebar shows Security after Understand, as its last group. Share Report
// (g 's') stays in NAV for the palette but is hidden from the sidebar and rail.
const grouped = ['overview', 'inventory', 'hotspots', 'codemap', 'history', 'file', 'architecture', 'complexity', 'quality', 'deps', 'ask', 'diagrams', 'security', 'external'];
let wrapper;
afterEach(() => { wrapper?.unmount(); delete window.insight; });
function setup() {
  const pinia = createPinia();
  setActivePinia(pinia);
  return { pinia, store: useInsightStore() };
}

describe('Core Insights navigation', () => {
  it('pins every screen and group in sidebar order', () => {
    expect(NAV.map((n) => [n.id, n.g])).toEqual(ids.map((id, i) => [id, groups[i]]));
    expect([...new Set(NAV.map((n) => n.g))]).toEqual(['c', 'b', 'a', 'x', 'u', 's', 'r']);
  });

  it('shows Core Insights first under Repository using the existing group label style', () => {
    const { pinia } = setup();
    wrapper = mount(AppSidebar, { global: { plugins: [pinia] } });
    const labels = wrapper.findAll('div').filter((n) => n.element.style.textTransform === 'uppercase');
    expect(labels.map((n) => n.text())).toEqual(['Core Insights', 'Codebase', 'Analyse', 'Understand', 'Security']);
    expect(labels[0].element.style.padding).toBe('6px 16px 4px');
    expect(labels[0].element.style.fontSize).toBe('0.6rem');
    expect(labels.slice(1).every((n) => n.element.style.padding === '12px 16px 4px')).toBe(true);
    expect(wrapper.get('[data-sidebar-repo-header]').element.compareDocumentPosition(labels[0].element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wrapper.findAll('[data-nav]').map((n) => n.attributes('data-nav'))).toEqual(grouped);
    expect(wrapper.find('[data-nav="report"]').exists()).toBe(false);
  });

  it('groups Commit History then Files under Codebase, and leaves Understand with Ask and Diagrams', () => {
    expect(NAV.filter((n) => n.g === 'b').map((n) => n.id)).toEqual(['history', 'file']);
    expect(NAV.filter((n) => n.g === 'u').map((n) => n.id)).toEqual(['ask', 'diagrams']);
    expect(NAV.some((n) => n.g === 'h')).toBe(false);
    const { pinia } = setup();
    wrapper = mount(AppSidebar, { global: { plugins: [pinia] } });
    const labels = wrapper.findAll('div').filter((n) => n.element.style.textTransform === 'uppercase').map((n) => n.text());
    expect(labels).not.toContain('History');
    expect(labels.indexOf('Codebase')).toBe(labels.indexOf('Core Insights') + 1);
    expect(labels.indexOf('Analyse')).toBe(labels.indexOf('Codebase') + 1);
  });

  it('keeps the collapsed rail order and shortcut tooltips aligned', () => {
    const { pinia, store } = setup();
    store.setState({ collapsed: true });
    wrapper = mount(AppSidebar, { global: { plugins: [pinia] } });
    expect(wrapper.findAll('[data-nav]').map((n) => n.attributes('data-nav'))).toEqual(grouped);
    expect(wrapper.find('[data-nav="report"]').exists()).toBe(false);
    ids.slice(0, 9).forEach((id, i) => expect(wrapper.get(`[data-nav="${id}"]`).attributes('title')).toContain('⌘' + (i + 1)));
    expect(wrapper.get('[data-nav="ask"]').attributes('title')).toContain('⌘J');
    expect(wrapper.get('[data-nav="history"]').attributes('title')).toBe('Commit History  ⌘5');
    expect(wrapper.get('[data-nav="file"]').attributes('title')).toBe('Files  ⌘6');
    expect(wrapper.get('[data-nav="quality"]').attributes('title')).toBe('Code Quality  ⌘9');
    ['deps', 'security', 'external', 'diagrams', 'report'].forEach((id) => expect(NAV.find((n) => n.id === id)).toMatchObject({ key: '', hint: '' }));
    expect(wrapper.get('[data-nav="codemap"] .mdi-map-outline').exists()).toBe(true);
    expect(wrapper.get('[data-nav="security"] .mdi-shield-alert-outline').exists()).toBe(true);
    expect(wrapper.get('[data-nav="external"] .mdi-earth-arrow-right').exists()).toBe(true);
  });

  it('adds a Security group after Understand, last in the sidebar, with Security and External Service Calls (EGRS-005)', () => {
    expect(NAV.filter((n) => n.g === 'x').map((n) => [n.id, n.label, n.icon])).toEqual([
      ['security', 'Security', 'shield-alert-outline'],
      ['external', 'External Service Calls', 'earth-arrow-right'],
    ]);
    expect(NAV.filter((n) => n.id === 'security')).toHaveLength(1);
    expect(NAV.filter((n) => n.g === 'a').map((n) => n.id)).not.toContain('security');
    // Appended after the number-shortcut range: ⌘1–⌘9 are unchanged.
    expect(NAV.findIndex((n) => n.id === 'external')).toBeGreaterThanOrEqual(9);
    expect(NAV.slice(0, 9).map((n) => [n.id, n.hint])).toEqual(ids.slice(0, 9).map((id, i) => [id, '⌘' + (i + 1)]));
    const { pinia } = setup();
    wrapper = mount(AppSidebar, { global: { plugins: [pinia] } });
    const labels = wrapper.findAll('div').filter((n) => n.element.style.textTransform === 'uppercase');
    const names = labels.map((n) => n.text());
    expect(names.indexOf('Security')).toBe(names.indexOf('Understand') + 1);
    expect(names.indexOf('Security')).toBe(names.length - 1);
    expect(names).not.toContain('Share');
    const sec = labels[names.indexOf('Security')].element;
    expect(sec.style.padding).toBe('12px 16px 4px');
    expect(sec.style.fontSize).toBe('0.6rem');
    expect(wrapper.get('[data-nav="external"]').text()).toContain('External Service Calls');
  });

  it('opens the nine ordered screens with Command numbers and retains Command J', async () => {
    const { pinia, store } = setup();
    window.insight = { getAppInfo: async () => ({ version: '1' }) };
    wrapper = shallowMount(App, { global: { plugins: [pinia], directives: { hover: {} } } });
    await flushPromises();
    store.go('overview');
    ids.slice(0, 9).forEach((id, i) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: String(i + 1), metaKey: true }));
      expect(store.scr).toBe(id);
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true }));
    expect(store.scr).toBe('ask');
  });

  it('lists palette destinations and runs them in the new order', () => {
    const { store } = setup();
    const items = palItems(store).filter((n) => n.label?.startsWith('Go to ') && n.label !== 'Go to Settings');
    expect(items.map((n) => n.label)).toEqual(['Overview', 'Size & Inventory', 'Hotspots', 'Code Map', 'Commit History', 'Files', 'Architecture', 'Complexity', 'Code Quality', 'Dependencies', 'Security', 'External Service Calls', 'Ask the Codebase', 'Diagrams', 'Share Report', 'Analysis Pipeline'].map((label) => 'Go to ' + label));
    items.forEach((n, i) => { n.run(); expect(store.scr).toBe(ids[i]); });
  });
});
