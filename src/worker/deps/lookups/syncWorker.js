// Worker-thread entry for ./syncBridge.js. Imports `moduleUrl`, awaits
// `exportName(args)` and posts `{ ok, value }` or `{ ok: false, error }` on the
// port it was given, then wakes the blocked caller through the shared signal.
// Every failure is caught here: the caller cannot observe worker 'error'
// events while it is blocked, so an uncaught error would only surface as a
// timeout.
import { workerData } from 'node:worker_threads';

const { moduleUrl, exportName, args, signal, port } = workerData;

let out;
try {
  const mod = await import(moduleUrl);
  const fn = mod[exportName];
  if (typeof fn !== 'function') throw new Error(`${exportName} is not a function exported by ${moduleUrl}`);
  out = { ok: true, value: await fn(args) };
} catch (err) {
  out = { ok: false, error: err instanceof Error ? err.message || String(err) : String(err) };
}

try {
  port.postMessage(out);
} catch (err) {
  port.postMessage({ ok: false, error: `result could not be sent back: ${err?.message ?? err}` });
}
Atomics.store(signal, 0, 1);
Atomics.notify(signal, 0);
port.close();
