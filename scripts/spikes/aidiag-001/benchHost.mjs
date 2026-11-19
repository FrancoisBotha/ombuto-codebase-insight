// AIDIAG-001 spike: the real inference host (src/inference/host.js
// attachHost), forked as a Node child process like the ASK-003 real-runtime
// test. The only difference from the host's own entry point: the free-RAM
// reading can be overridden with AIDIAG001_FREE_MEM_BYTES, so the bench can
// load the host's maximum context (8,192) on a machine whose free RAM would
// otherwise derive 2,048. Everything else (CPU-only load, threads, grammar,
// streaming) is the host's own code.
import os from 'node:os';
import { attachHost } from '../../../src/inference/host.js';

const override = Number(process.env.AIDIAG001_FREE_MEM_BYTES);

attachHost(
  {
    on: (event, fn) => process.on(event, fn),
    off: (event, fn) => process.off(event, fn),
    postMessage: (msg) => process.connected && process.send(msg),
  },
  {
    system: {
      freeMemBytes: () => (override > 0 ? override : os.freemem()),
      physicalCores: () => Math.max(1, Math.floor((os.availableParallelism?.() ?? os.cpus().length) / 2)),
      pid: () => process.pid,
    },
  },
);
process.on('disconnect', () => process.exit(0));
