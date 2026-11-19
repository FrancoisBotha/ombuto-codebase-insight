// The elkjs calls shared by the layout worker
// (src/renderer/workers/moduleLayout.worker.js) and in-process test runners.
// Kept apart from moduleLayout.js so the worker bundle does not pull in the
// code that spawns the worker.
//
// The worker answers two requests (generalised for epic 17, CDIAG-009):
//   { id, graph }    an ELK JSON graph (the Epic 06 module map) → { id, layout: laid-out ELK graph }
//   { id, diagram }  diagramLayoutInput(model) of a box or graph diagram
//                    → { id, layout: positions by model id } (diagramLayoutCore.js)
// and { id, error } when the layout fails.
import { layoutDiagramWith } from './diagramLayoutCore.js';

/** Run elkjs on one ELK graph. */
export const runElkLayout = (elk, graph) => elk.layout(graph);

/**
 * Worker side: lay out `data.graph` or `data.diagram` with `elk`; never throws.
 * @returns {Promise<{id: number, layout: object} | {id: number, error: string}>}
 */
export async function handleLayoutRequest(elk, data) {
  const id = data?.id;
  try {
    if (data?.diagram !== undefined) return { id, layout: await layoutDiagramWith(elk, data.diagram) };
    return { id, layout: await runElkLayout(elk, data.graph) };
  } catch (err) {
    return { id, error: err?.message ?? String(err) };
  }
}
