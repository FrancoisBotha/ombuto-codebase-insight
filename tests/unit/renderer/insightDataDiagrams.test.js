// The diagrams data seam sends plain objects over IPC (epic 17 FR-112, FR-113).
// A gallery card's scope lives in reactive state, so it reaches the seam as a
// Vue proxy. Electron's IPC structured-clones its arguments and rejects a proxy
// ("An object could not be cloned"); the seam swallowed that and the canvas
// stayed empty. The mock bridge below clones like Electron does.
import { describe, it, expect, afterEach } from 'vitest';
import { reactive } from 'vue';
import * as data from '../../../src/renderer/data/insightData.js';

/** A bridge method that structured-clones its arguments, as ipcRenderer.invoke does. */
function cloning(calls, result) {
  return async (...args) => {
    calls.push(structuredClone(args));
    return result;
  };
}

describe('insightData.js — diagrams over IPC with reactive arguments', () => {
  afterEach(() => {
    delete globalThis.window;
  });

  it('fetchDiagram sends a reactive scope and options as plain objects', async () => {
    const calls = [];
    globalThis.window = { insight: { diagrams: { get: cloning(calls, { type: 'erd', kind: 'box' }) } } };
    const card = reactive({ type: 'erd', scope: { kind: 'repo', path: null } });
    const res = await data.fetchDiagram(card.type, card.scope, reactive({ hops: 2 }));
    expect(res).toEqual({ type: 'erd', kind: 'box' });
    expect(calls).toEqual([['erd', { kind: 'repo', path: null }, { hops: 2 }]]);
  });

  it('fetchDiagram keeps a missing scope and options as null', async () => {
    const calls = [];
    globalThis.window = { insight: { diagrams: { get: cloning(calls, { type: 'git_graph' }) } } };
    await data.fetchDiagram('git_graph');
    expect(calls).toEqual([['git_graph', null, null]]);
  });

  it('generateAiDiagram and fetchAiDiagram send a reactive scope as a plain object', async () => {
    const calls = [];
    globalThis.window = {
      insight: { diagrams: { generateAi: cloning(calls, { ok: true, requestId: 'r1' }), getAi: cloning(calls, { ok: true }) } },
    };
    const scope = reactive({ kind: 'module', path: 'src/app' });
    expect(await data.generateAiDiagram('architecture', scope, reactive({ question: 'q' }))).toEqual({ ok: true, requestId: 'r1' });
    expect(await data.fetchAiDiagram('architecture', scope)).toEqual({ ok: true });
    expect(calls).toEqual([
      ['architecture', { kind: 'module', path: 'src/app' }, { question: 'q' }],
      ['architecture', { kind: 'module', path: 'src/app' }, null],
    ]);
  });
});
