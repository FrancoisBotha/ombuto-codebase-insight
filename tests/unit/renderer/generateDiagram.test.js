// @vitest-environment happy-dom
// CDIAG-011 (epic 17 FR-118): "+ Generate diagram" picks a type and a scope
// (module, folder or file where the type allows it) and opens the result. A
// result over the box / node limit says "showing N of M" and prompts to
// narrow the scope.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import {
  generateTypeOptions, scopeOptions, generateRequest, pathSuggestions, truncationNotice, SCOPE_LABELS,
} from '../../../src/renderer/lib/generateDiagramModel.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, TYPE_SCOPES } from '../../../src/shared/diagrams/diagramModel.js';
import { erdModel, classModel, moduleGraphModel } from '../../fixtures/diagrams/models.js';

const elk = new ELK();

const group = (type, diagrams = [], over = {}) => ({
  type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: [...TYPE_SCOPES[type]], available: true, reason: null, diagrams, ...over,
});
const card = (m) => ({ type: m.type, scope: m.scope, title: m.title, source: m.source, counts: {} });
const listOf = (models, over = {}) => ({
  commitSha: 'c0ffee12',
  groups: DIAGRAM_TYPES.map((t) => over[t] ?? group(t, models.filter((m) => m.type === t).map(card))),
});

// --- the pure model ---------------------------------------------------------------

describe('generateDiagramModel', () => {
  it('offers every computed type with its availability', () => {
    const list = listOf([erdModel()], { infra: group('infra', [], { available: false, reason: 'Waiting for "Transform" to finish' }) });
    const opts = generateTypeOptions(list);
    expect(opts.map((o) => o.type)).toEqual(DIAGRAM_TYPES);
    expect(opts.find((o) => o.type === 'infra')).toMatchObject({ available: false, reason: 'Waiting for "Transform" to finish' });
    expect(opts.find((o) => o.type === 'erd')).toMatchObject({ available: true, label: DIAGRAM_LABELS.erd });
    expect(generateTypeOptions(null).every((o) => o.available === false)).toBe(true);
  });

  it('offers the scopes each type allows', () => {
    expect(scopeOptions('class').map((s) => s.kind)).toEqual(['module', 'folder', 'file']);
    expect(scopeOptions('cochange').map((s) => s.kind)).toEqual(['file', 'module']);
    expect(scopeOptions('erd').map((s) => s.kind)).toEqual(['repo', 'folder']);
    expect(scopeOptions('module_graph')).toEqual([{ kind: 'repo', label: SCOPE_LABELS.repo, needsPath: false }]);
    expect(scopeOptions('class').every((s) => s.needsPath)).toBe(true);
  });

  it('builds a normalised request, or says what is missing', () => {
    expect(generateRequest({ type: 'class', scopeKind: 'folder', path: './src/models/' })).toEqual({ ok: true, type: 'class', scope: { kind: 'folder', path: 'src/models' }, error: null });
    expect(generateRequest({ type: 'class', scopeKind: 'file', path: 'src\\a.ts' }).scope).toEqual({ kind: 'file', path: 'src/a.ts' });
    expect(generateRequest({ type: 'erd', scopeKind: 'folder', path: '' }).scope).toEqual({ kind: 'folder', path: '' });
    expect(generateRequest({ type: 'erd', scopeKind: 'repo' }).scope).toEqual({ kind: 'repo', path: null });
    expect(generateRequest({ type: 'git_graph', scopeKind: 'range' }).scope).toEqual({ kind: 'range', path: null });
    const missing = generateRequest({ type: 'class', scopeKind: 'module', path: '  ' });
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/module/i);
    expect(generateRequest({ type: 'class', scopeKind: 'repo' }).ok).toBe(false);
    expect(generateRequest({ type: 'nope', scopeKind: 'repo' }).ok).toBe(false);
  });

  it('suggests paths from the gallery and the open file', () => {
    const list = listOf([classModel()]);
    expect(pathSuggestions(list, 'class', 'module')).toEqual(['src/models']);
    expect(pathSuggestions(list, 'import_neighbourhood', 'file', { currentFile: 'src/a.ts' })).toEqual(['src/a.ts']);
  });

  it('says "showing N of M" for a result over the limit', () => {
    const m = { ...erdModel(), completeness: { shown: 150, total: 412, limit: 150, truncated: true, notes: [] } };
    expect(truncationNotice(m)).toEqual({ shown: 150, total: 412, text: 'Showing 150 of 412 tables, the largest. Narrow the scope to see the rest.' });
    expect(truncationNotice(erdModel())).toBeNull();
    const g = { ...moduleGraphModel(), completeness: { shown: 300, total: 301, limit: 300, truncated: true, notes: [] } };
    expect(truncationNotice(g).text).toMatch(/^Showing 300 of 301 modules/);
  });
});

// --- the dialog on the Diagrams screen ----------------------------------------------

function bridge(models, list = listOf(models)) {
  const calls = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(list),
      get: (type, scope, options) => {
        calls.push([type, scope]);
        const m = models.find((x) => x.type === type && JSON.stringify(x.scope) === JSON.stringify(scope));
        return Promise.resolve(m ?? { ...erdModel(), type, kind: DIAGRAM_KIND[type], scope, title: `${DIAGRAM_LABELS[type]} for ${scope?.path ?? 'repo'}`, boxes: [], nodes: [], edges: [] });
      },
    },
  };
  return calls;
}

let pinia;
async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
}
async function mountView() {
  const w = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await settle();
  return w;
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  setModuleLayoutRunner((g) => elk.layout(g));
});
afterEach(() => {
  setModuleLayoutRunner(null);
  delete window.insight;
  document.body.innerHTML = '';
});

describe('+ Generate diagram (criterion 6)', () => {
  it('the + button opens the dialog', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    const plus = w.get('[data-test="dg-generate"]');
    expect(plus.attributes('disabled')).toBeUndefined();
    expect(plus.attributes('title')).toBe('Generate diagram');
    await plus.trigger('click');
    expect(w.find('[data-test="dg-gen-dialog"]').exists()).toBe(true);
    w.unmount();
  });

  it('picks a type and a folder scope and opens the result', async () => {
    const calls = bridge([erdModel(), classModel()]);
    const w = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('class');
    const kinds = w.findAll('[data-test="dg-gen-scope"]');
    expect(kinds.map((k) => k.attributes('data-kind'))).toEqual(['module', 'folder', 'file']);
    await kinds[1].trigger('click');
    await w.get('[data-test="dg-gen-path"]').setValue('src/models');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(w.find('[data-test="dg-gen-dialog"]').exists()).toBe(false);
    expect(calls.at(-1)).toEqual(['class', { kind: 'folder', path: 'src/models' }]);
    expect(useInsightStore().state.dgOpen).toMatchObject({ type: 'class', scope: { kind: 'folder', path: 'src/models' } });
    expect(w.get('[data-test="dg-title"]').text()).toContain('src/models');
    w.unmount();
  });

  it('a type with only a repo scope needs no path', async () => {
    const calls = bridge([erdModel(), moduleGraphModel()]);
    const w = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('module_graph');
    expect(w.find('[data-test="dg-gen-path"]').exists()).toBe(false);
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(calls.at(-1)).toEqual(['module_graph', { kind: 'repo', path: null }]);
    w.unmount();
  });

  it('says what is missing and keeps the dialog open', async () => {
    const calls = bridge([erdModel()]);
    const w = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-type"]').setValue('import_neighbourhood');
    await w.get('[data-test="dg-gen-submit"]').trigger('click');
    await settle();
    expect(w.get('[data-test="dg-gen-error"]').text()).toMatch(/file/i);
    expect(w.find('[data-test="dg-gen-dialog"]').exists()).toBe(true);
    expect(calls.some(([t]) => t === 'import_neighbourhood')).toBe(false);
    w.unmount();
  });

  it('marks unavailable types with the reason and Cancel / Escape close it', async () => {
    bridge([erdModel()], listOf([erdModel()], { infra: group('infra', [], { available: false, reason: 'Waiting for "Transform" to finish' }) }));
    const w = await mountView();
    await w.get('[data-test="dg-generate"]').trigger('click');
    const infra = w.get('[data-test="dg-gen-type"] option[value="infra"]');
    expect(infra.attributes('disabled')).toBeDefined();
    expect(infra.text()).toContain('Waiting for "Transform" to finish');
    await w.get('[data-test="dg-gen-cancel"]').trigger('click');
    expect(w.find('[data-test="dg-gen-dialog"]').exists()).toBe(false);
    await w.get('[data-test="dg-generate"]').trigger('click');
    await w.get('[data-test="dg-gen-dialog"]').trigger('keydown', { key: 'Escape' });
    expect(w.find('[data-test="dg-gen-dialog"]').exists()).toBe(false);
    w.unmount();
  });

  it('over the limit, says showing N of M and prompts to narrow the scope', async () => {
    const big = { ...classModel(), completeness: { ...classModel().completeness, shown: 2, total: 9, limit: 2, truncated: true, notes: [{ key: 'truncated', count: 2, label: 'showing 2 of 9' }] } };
    bridge([big]);
    const w = await mountView();
    const strip = w.get('[data-test="dg-truncated"]');
    expect(strip.text()).toContain('Showing 2 of 9');
    expect(strip.text()).toMatch(/Narrow the scope/);
    expect(w.get('[data-test="dg-footer"]').text()).toContain('showing 2 of 9');
    await strip.get('[data-test="dg-narrow"]').trigger('click');
    const dlg = w.get('[data-test="dg-gen-dialog"]');
    expect(dlg.get('[data-test="dg-gen-type"]').element.value).toBe('class');
    expect(dlg.get('[data-test="dg-gen-path"]').element.value).toBe('src/models');
    w.unmount();
  });
});
