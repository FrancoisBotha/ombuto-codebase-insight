// Module Graph layout runs elkjs in a renderer web worker, off the UI thread
// (epic 6 NFR-011): layoutModuleGraph posts the ELK graph to a module worker
// and resolves with its reply; the worker answers with handleLayoutRequest.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ELK from 'elkjs/lib/elk.bundled.js';
import {
  layoutModuleGraph, handleLayoutRequest, setModuleLayoutRunner, resetLayoutWorker,
} from '../../../src/renderer/lib/moduleLayout.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const GRAPH = { id: 'root', children: [{ id: 'a', width: 100, height: 40 }, { id: 'b', width: 100, height: 40 }], edges: [{ id: 'e', sources: ['a'], targets: ['b'] }] };

class FakeWorker {
  static instances = [];
  constructor(url, options) {
    this.url = String(url);
    this.options = options;
    this.posted = [];
    FakeWorker.instances.push(this);
  }
  postMessage(msg) {
    this.posted.push(msg);
    queueMicrotask(() => this.onmessage?.({ data: { id: msg.id, layout: { ...msg.graph, width: 42, height: 7 } } }));
  }
  terminate() {}
}

describe('layoutModuleGraph', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setModuleLayoutRunner(null);
    resetLayoutWorker();
    FakeWorker.instances = [];
  });

  it('computes the layout in a module web worker, not on the UI thread', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    const layout = await layoutModuleGraph(GRAPH);
    expect(FakeWorker.instances).toHaveLength(1);
    const w = FakeWorker.instances[0];
    expect(w.url).toMatch(/moduleLayout\.worker\.js/);
    expect(w.options).toEqual({ type: 'module' });
    expect(w.posted[0].graph).toEqual(GRAPH);
    expect(layout.width).toBe(42);
  });

  it('reuses one worker across layouts', async () => {
    vi.stubGlobal('Worker', FakeWorker);
    await layoutModuleGraph(GRAPH);
    await layoutModuleGraph(GRAPH);
    expect(FakeWorker.instances).toHaveLength(1);
  });

  it('rejects when no Worker is available', async () => {
    vi.stubGlobal('Worker', undefined);
    await expect(layoutModuleGraph(GRAPH)).rejects.toThrow(/worker/i);
  });
});

describe('handleLayoutRequest (worker side)', () => {
  it('runs elkjs and answers with the request id', async () => {
    const reply = await handleLayoutRequest(new ELK(), { id: 7, graph: GRAPH });
    expect(reply.id).toBe(7);
    expect(reply.layout.children.find((c) => c.id === 'a').x).toBeTypeOf('number');
  });

  it('answers with an error message instead of throwing', async () => {
    const reply = await handleLayoutRequest({ layout: () => Promise.reject(new Error('boom')) }, { id: 1, graph: GRAPH });
    expect(reply).toEqual({ id: 1, error: 'boom' });
  });

  it('the worker script imports elkjs and replies through handleLayoutRequest', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/renderer/workers/moduleLayout.worker.js'), 'utf8');
    expect(src).toMatch(/from 'elkjs\/lib\/elk\.bundled\.js'/);
    expect(src).toMatch(/handleLayoutRequest/);
    expect(src).toMatch(/postMessage/);
  });
});
