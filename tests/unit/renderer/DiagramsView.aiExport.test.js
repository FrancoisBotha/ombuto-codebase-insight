// @vitest-environment happy-dom
// AIDIAG-008 (epic 18, NFR-036): the Diagrams Export menu marks AI-assisted
// diagrams in every format: a header comment in .mmd and .puml (and Copy
// Mermaid), a footer note in .svg and in the .png rasterised from it.
// Computed diagrams export as before.
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { setPngRasteriser } from '../../../src/renderer/lib/diagramSvg.js';
import { toMermaid, toPlantUml } from '../../../src/shared/diagrams/diagramSource.js';
import { exportSource } from '../../../src/shared/diagrams/aiMarker.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND } from '../../../src/shared/diagrams/diagramModel.js';
import { erdModel, hostileErdModel, HOSTILE } from '../../fixtures/diagrams/models.js';

const elk = new ELK();
const AI = { provider: 'Ollama', model: 'llama3.2-3b', commit: 'c0ffee1234567890' };

const group = (type, diagrams = []) => ({ type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: ['repo'], available: true, reason: null, diagrams });
const listOf = (models) => ({
  commitSha: 'c0ffee12',
  groups: DIAGRAM_TYPES.map((t) => group(t, models.filter((m) => m.type === t).map((m) => ({ type: m.type, scope: m.scope, title: m.title, source: m.source, counts: {} })))),
});

function bridge(models) {
  const exports = [];
  const copies = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(listOf(models)),
      get: (type, scope) => Promise.resolve(models.find((m) => m.type === type && JSON.stringify(m.scope) === JSON.stringify(scope)) ?? null),
      export: (req) => { exports.push(req); return Promise.resolve({ ok: true, path: `/tmp/${req.fileName}` }); },
      copy: (text) => { copies.push(text); return Promise.resolve({ ok: true }); },
    },
  };
  return { exports, copies };
}

let pinia;
async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
  await flushPromises();
}
async function mountView() {
  const wrapper = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await settle();
  return wrapper;
}
async function exportAll(w) {
  for (const id of ['mmd', 'puml', 'svg', 'png', 'copy']) {
    await w.get('[data-test="dg-export"]').trigger('click');
    await flushPromises();
    await w.get(`[data-test="dg-export-item"][data-id="${id}"]`).trigger('click');
    await settle();
  }
}

let rasterised;
beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  useRepoStore().repo = { name: 'harbor', path: '/r/harbor', repoId: 'r1', headSha: 'c0ffee1234567890' };
  setModuleLayoutRunner((g) => elk.layout(g));
  rasterised = [];
  setPngRasteriser(async (svg) => { rasterised.push(svg); return new Uint8Array([137, 80, 78, 71]); });
});
afterEach(() => {
  setModuleLayoutRunner(null);
  setPngRasteriser(null);
  delete window.insight;
  document.body.innerHTML = '';
});

describe('AI-assisted exports from the Diagrams screen', () => {
  it('marks .mmd, .puml, Copy Mermaid, .svg and .png', async () => {
    const m = { ...erdModel(), aiAssisted: AI };
    const { exports, copies } = bridge([m]);
    const w = await mountView();
    await exportAll(w);
    const by = Object.fromEntries(exports.map((e) => [e.format, e.data]));
    expect(by.mmd).toBe(exportSource(m, 'mermaid'));
    expect(by.mmd).toMatch(/AI-assisted diagram/);
    expect(by.mmd).toContain('Provider: Ollama');
    expect(by.puml.startsWith("' AI-assisted diagram\n")).toBe(true);
    expect(by.puml).toBe(exportSource(m, 'plantuml'));
    expect(copies).toEqual([by.mmd]);
    expect(by.svg).toContain('data-ai-footer');
    expect(by.svg).toContain('AI-assisted diagram · Provider: Ollama · Model: llama3.2-3b · Commit: c0ffee1234567890');
    expect(rasterised).toHaveLength(1);
    expect(rasterised[0]).toContain('data-ai-footer');
    w.unmount();
  });

  it('leaves computed exports unchanged', async () => {
    const m = erdModel();
    const { exports, copies } = bridge([m]);
    const w = await mountView();
    await exportAll(w);
    const by = Object.fromEntries(exports.map((e) => [e.format, e.data]));
    expect(by.mmd).toBe(toMermaid(m).text);
    expect(by.puml).toBe(toPlantUml(m).text);
    expect(copies).toEqual([toMermaid(m).text]);
    expect(by.svg).not.toContain('AI-assisted');
    expect(rasterised[0]).not.toContain('AI-assisted');
    w.unmount();
  });

  it('escapes hostile labels and marker fields in every format', async () => {
    const m = { ...hostileErdModel(), aiAssisted: { provider: HOSTILE[2], model: HOSTILE[1], commit: HOSTILE[3] } };
    const { exports } = bridge([m]);
    const w = await mountView();
    await exportAll(w);
    const by = Object.fromEntries(exports.map((e) => [e.format, e.data]));
    expect(by.mmd).toBe(exportSource(m, 'mermaid'));
    expect(by.puml).toBe(exportSource(m, 'plantuml'));
    for (const text of [by.mmd, by.puml, by.svg, rasterised[0]]) expect(text).not.toMatch(/<script[\s>]/i);
    // text formats: no label or marker field can start a new line
    for (const text of [by.mmd, by.puml]) expect(text).not.toContain('flowchart LR\n  evil');
    // the SVG / PNG footer is one line of escaped text
    const footer = /<g data-ai-footer="true">.*?<\/g>/s.exec(by.svg)[0];
    expect(footer).not.toMatch(/[\r\n]/);
    expect(footer).toContain('&lt;script&gt;');
    expect(rasterised[0]).toContain(footer);
    expect(by.puml.match(/^@enduml$/gm)).toHaveLength(1);
    w.unmount();
  });
});
