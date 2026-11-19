// Layout off the UI thread (epic 6 NFR-011; generalised for epic 17 FR-113,
// NFR-031 in CDIAG-009). The renderer posts either the Module Graph's ELK
// graph (built by moduleGraphModel.buildElkGraph; layoutModuleGraph) or a box
// / graph diagram's layout input (diagramLayoutCore.diagramLayoutInput;
// layoutDiagram) to one module web worker,
// src/renderer/workers/moduleLayout.worker.js, which runs elkjs and answers
// through handleLayoutRequest. One worker is kept for the session; requests
// carry an id so overlapping layouts resolve to their own reply.
//
// Tests (and only tests) swap the worker for an in-process runner with
// setModuleLayoutRunner: happy-dom / Node have no Vite-built module worker.

let runner = null;
let worker = null;
let nextId = 0;
const pending = new Map();

import { layoutDiagramWith, diagramLayoutInput } from './diagramLayoutCore.js';

export { runElkLayout, handleLayoutRequest } from './moduleLayoutCore.js';

/** Test seam: lay out with `fn(graph) → Promise<layout>` instead of the worker; null restores the worker. */
export function setModuleLayoutRunner(fn) {
  runner = typeof fn === 'function' ? fn : null;
}

function failAll(message) {
  for (const { reject } of pending.values()) reject(new Error(message));
  pending.clear();
}

/** Drop the worker (tests; a crashed worker is replaced on the next layout). */
export function resetLayoutWorker() {
  try {
    worker?.terminate?.();
  } catch {
    /* already gone */
  }
  worker = null;
  failAll('Module layout worker was reset');
}

function getWorker() {
  if (worker) return worker;
  if (typeof Worker !== 'function') throw new Error('Web Worker is not available for the module graph layout');
  worker = new Worker(new URL('../workers/moduleLayout.worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event) => {
    const { id, layout, error } = event.data ?? {};
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    if (error !== undefined) p.reject(new Error(error));
    else p.resolve(layout);
  };
  worker.onerror = (event) => {
    worker = null;
    failAll(event?.message || 'Module layout worker failed');
  };
  return worker;
}

function post(message) {
  let w;
  try {
    w = getWorker();
  } catch (err) {
    return Promise.reject(err);
  }
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage({ id, ...message });
  });
}

/**
 * Lay out an ELK graph in the layout web worker.
 * @param {object} graph  ELK JSON graph
 * @returns {Promise<object>} the laid-out ELK graph
 */
export function layoutModuleGraph(graph) {
  if (runner) return Promise.resolve().then(() => runner(graph));
  return post({ graph });
}

/**
 * Lay out a box or graph diagram model (src/shared/diagrams/diagramModel.js)
 * in the layout web worker. Rejects for the git graph (lane layout).
 * @param {object} model  a diagram model with kind 'box' or 'graph'
 * @returns {Promise<{kind: string, width: number, height: number, boxes?: object, nodes?: object, edges: object}>}
 */
export function layoutDiagram(model) {
  let input;
  try {
    input = diagramLayoutInput(model);
  } catch (err) {
    return Promise.reject(err);
  }
  if (runner) return Promise.resolve().then(() => layoutDiagramWith({ layout: (g) => runner(g) }, input));
  return post({ diagram: input });
}
