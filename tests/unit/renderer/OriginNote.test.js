// @vitest-environment happy-dom
// The shared origin-note component (epic 32 §6, PIPE-006): one muted line
// under a screen header with mdi-history at .72rem, read from the open
// commit's run (pipeline:origin). No note for '{}' or an all-ran run, and it
// never replaces or dims the data. Also checks the IPC wiring and that each
// listed screen places the note beside (never instead of) its content.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import OriginNote from '../../../src/renderer/components/OriginNote.vue';
import { IPC } from '../../../src/shared/ipcChannels.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const HEAD = 'h'.repeat(40);
const OLD = '3f2a91c' + '0'.repeat(33);

function mountNote(kind, origin) {
  const fn = vi.fn(async () => origin);
  window.insight = { run: { origin: fn } };
  const w = mount(OriginNote, { props: { kind }, global: { plugins: [createPinia()] } });
  return { w, fn };
}

afterEach(() => {
  delete window.insight;
});

describe('OriginNote', () => {
  it('renders one muted line with mdi-history at .72rem when results were carried', async () => {
    const { w, fn } = mountNote('dependencies', {
      runId: 3, commitSha: HEAD, stageSwitches: { dependencies: { state: 'carried', fromCommit: OLD } },
      commits: { [OLD]: Math.floor(Date.now() / 1000) - 2 * 86_400 }, embedCoverage: null,
    });
    await flushPromises();
    expect(fn).toHaveBeenCalled();
    const note = w.find('[data-origin-note]');
    expect(note.exists()).toBe(true);
    expect(note.attributes('data-kind')).toBe('dependencies');
    expect(note.text()).toBe('Dependencies from 3f2a91c · 2 days ago');
    const icon = note.find('.mdi.mdi-history');
    expect(icon.exists()).toBe(true);
    expect(icon.attributes('style')).toMatch(/font-size:\s*\.72rem|font-size:\s*0\.72rem/);
    expect(note.attributes('style')).toMatch(/var\(--om-text-muted\)/);
    // A note, not a filter: nothing about it dims anything.
    expect(note.attributes('style')).not.toMatch(/opacity/);
    expect(note.attributes('title')).toBeTruthy();
  });

  it("shows nothing for an old run's '{}' or a run where every switch ran", async () => {
    for (const stageSwitches of [{}, { dependencies: { state: 'ran', fromCommit: null }, embed_code: { state: 'ran', fromCommit: null } }]) {
      const { w } = mountNote('dependencies', { runId: 1, commitSha: HEAD, stageSwitches, commits: {}, embedCoverage: { covered: 1, total: 2, pct: 50 } });
      await flushPromises();
      expect(w.find('[data-origin-note]').exists()).toBe(false);
      expect(w.html()).toBe('<!--v-if-->');
    }
  });

  it('shows nothing without the bridge or when the query fails', async () => {
    window.insight = {};
    const w = mount(OriginNote, { props: { kind: 'history' }, global: { plugins: [createPinia()] } });
    await flushPromises();
    expect(w.find('[data-origin-note]').exists()).toBe(false);
    window.insight = { run: { origin: vi.fn(async () => { throw new Error('boom'); }) } };
    const w2 = mount(OriginNote, { props: { kind: 'history' }, global: { plugins: [createPinia()] } });
    await flushPromises();
    expect(w2.find('[data-origin-note]').exists()).toBe(false);
  });

  it("Ask's index note shows the coverage while embed_code was off", async () => {
    const { w } = mountNote('index', {
      runId: 3, commitSha: HEAD, stageSwitches: { embed_code: { state: 'off', fromCommit: OLD } }, commits: {},
      embedCoverage: { covered: 94, total: 100, pct: 94 },
    });
    await flushPromises();
    expect(w.find('[data-origin-note]').text()).toBe('Index covers 94% of files');
  });
});

describe('origin note wiring', () => {
  it('has a pipeline:origin channel, a preload bridge method and a main handler', () => {
    expect(IPC.RUN_ORIGIN).toBe('pipeline:origin');
    const preload = read('src/preload/preload.cjs');
    expect(preload).toContain("RUN_ORIGIN: 'pipeline:origin'");
    expect(preload).toMatch(/origin:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(IPC\.RUN_ORIGIN\)/);
    const main = read('src/main/main.js');
    expect(main).toMatch(/ipcMain\.handle\(IPC\.RUN_ORIGIN\b/);
    expect(main).toContain('getRunOrigin(');
  });

  it.each([
    ['src/renderer/views/DepsView.vue', /<OriginNote\b[^>]*:kind="DT === 'secrets' \? 'secrets' : 'dependencies'"/],
    ['src/renderer/views/HotspotsView.vue', /<OriginNote\b[^>]*:kind=/],
    ['src/renderer/views/HistoryView.vue', /<OriginNote\b[^>]*kind="history"/],
    ['src/renderer/views/FileView.vue', /<OriginNote\b[^>]*kind="ownership"/],
    ['src/renderer/components/ModuleSummaryBlock.vue', /<OriginNote\b[^>]*kind="summaries"/],
    ['src/renderer/views/AskView.vue', /<OriginNote\b[^>]*kind="index"/],
  ])('%s places the origin note', (file, pattern) => {
    expect(read(file)).toMatch(pattern);
  });
});
