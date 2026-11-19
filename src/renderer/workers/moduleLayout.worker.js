// Layout web worker: runs elkjs off the UI thread for the Module Graph (epic 6
// NFR-011) and, generalised in CDIAG-009, for box and graph diagrams (epic 17
// FR-113, NFR-031). Receives { id, graph } (an ELK JSON graph) or
// { id, diagram } (a diagram's layout input) and replies with { id, layout }
// or { id, error }. See src/renderer/lib/moduleLayout.js and moduleLayoutCore.js.
import ELK from 'elkjs/lib/elk.bundled.js';
import { handleLayoutRequest } from '../lib/moduleLayoutCore.js';

const elk = new ELK();

self.onmessage = async (event) => {
  self.postMessage(await handleLayoutRequest(elk, event.data));
};
