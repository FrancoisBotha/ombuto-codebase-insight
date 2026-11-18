// The elkjs call shared by the Module Graph layout worker
// (src/renderer/workers/moduleLayout.worker.js) and in-process test runners.
// Kept apart from moduleLayout.js so the worker bundle does not pull in the
// code that spawns the worker.

/** Run elkjs on one ELK graph. */
export const runElkLayout = (elk, graph) => elk.layout(graph);

/**
 * Worker side: lay out `data.graph` with `elk`; never throws.
 * @returns {Promise<{id: number, layout: object} | {id: number, error: string}>}
 */
export async function handleLayoutRequest(elk, data) {
  const id = data?.id;
  try {
    return { id, layout: await runElkLayout(elk, data.graph) };
  } catch (err) {
    return { id, error: err?.message ?? String(err) };
  }
}
