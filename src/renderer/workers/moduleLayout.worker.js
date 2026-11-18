// Module Graph layout web worker (epic 6 NFR-011): runs elkjs off the UI
// thread. Receives { id, graph } (an ELK JSON graph) and replies with
// { id, layout } or { id, error }. See src/renderer/lib/moduleLayout.js.
import ELK from 'elkjs/lib/elk.bundled.js';
import { handleLayoutRequest } from '../lib/moduleLayoutCore.js';

const elk = new ELK();

self.onmessage = async (event) => {
  self.postMessage(await handleLayoutRequest(elk, event.data));
};
