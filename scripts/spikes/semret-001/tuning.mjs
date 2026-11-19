// SEMRET-001 indexing-speed tuning (AC3): can CPU-only embedding get closer
// to NFR-029? Embeds the first N chunks of this repo's src/ with one
// candidate under a few host configurations and records chunks/sec.
//
//   node scripts/spikes/semret-001/tuning.mjs [--model id] [--chunks 600]
//
// Configurations: thread counts (the host default is physical cores - 1),
// token caps per chunk, and two hosts in parallel splitting the cores (the
// Epic 10 host holds one context; two sequences need two contexts).
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { INFERENCE_MSG } from '../../../src/shared/inferenceProtocol.js';
import { CANDIDATES } from './candidates.mjs';
import { CHUNK_PARAMS, embedText } from './chunker.mjs';
import { chunkCorpus, loadCorpus } from './fixture.mjs';
import { EMBED_OP } from './embedHost.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const RESULTS = path.join(here, 'results.json');
const MODELS_DIR = process.env.SEMRET001_MODELS_DIR ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'semret-001-models');
const args = process.argv.slice(2);
const arg = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const MODEL = arg('--model', CANDIDATES[0].id);
const N = Number(arg('--chunks', '600'));
const BATCH = 32;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function startHost() {
  const child = fork(path.join(here, 'embedHost.mjs'), [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  let seq = 0;
  const pending = new Map();
  let readyResolve;
  const ready = new Promise((r) => (readyResolve = r));
  child.on('message', (m) => {
    if (m.type === INFERENCE_MSG.READY) return readyResolve();
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    if (m.type === INFERENCE_MSG.ERROR) p.reject(new Error(m.message));
    else p.resolve(m.result);
  });
  const call = (op, payload = {}) =>
    new Promise((resolve, reject) => {
      const id = `r${++seq}`;
      pending.set(id, { resolve, reject });
      child.send({ type: INFERENCE_MSG.REQUEST, id, op, ...payload });
    });
  return { ready, call, kill: () => child.kill() };
}

async function run(texts, { hosts = 1, threads, maxTokens }) {
  const cand = CANDIDATES.find((c) => c.id === MODEL);
  const hs = Array.from({ length: hosts }, startHost);
  try {
    await Promise.all(hs.map((h) => h.ready));
    await Promise.all(hs.map((h) => h.call(EMBED_OP.LOAD, { modelPath: path.join(MODELS_DIR, cand.filename), options: { contextSize: 2048, threads } })));
    const batches = [];
    for (let i = 0; i < texts.length; i += BATCH) batches.push(texts.slice(i, i + BATCH));
    const t0 = performance.now();
    let next = 0;
    await Promise.all(
      hs.map(async (h) => {
        while (next < batches.length) {
          const b = batches[next++];
          await h.call(EMBED_OP.EMBED, { texts: b, maxTokens });
        }
      }),
    );
    const secs = (performance.now() - t0) / 1000;
    return Math.round((texts.length / secs) * 10) / 10;
  } finally {
    hs.forEach((h) => h.kill());
  }
}

async function main() {
  await ensureGrammarsLoaded();
  const cand = CANDIDATES.find((c) => c.id === MODEL);
  const chunks = chunkCorpus(loadCorpus(path.join(root, 'src'), 'distractor/src/')).slice(0, N);
  const texts = chunks.map((c) => embedText(c, cand.docPrefix));
  const physical = Math.max(1, Math.floor(os.cpus().length / 2));
  const configs = [
    { label: `1 host, ${physical - 1} threads (host default), ${CHUNK_PARAMS.maxChunkTokens} tokens`, hosts: 1, threads: physical - 1, maxTokens: CHUNK_PARAMS.maxChunkTokens },
    { label: `1 host, ${physical} threads, ${CHUNK_PARAMS.maxChunkTokens} tokens`, hosts: 1, threads: physical, maxTokens: CHUNK_PARAMS.maxChunkTokens },
    { label: `1 host, ${os.cpus().length} threads (SMT), ${CHUNK_PARAMS.maxChunkTokens} tokens`, hosts: 1, threads: os.cpus().length, maxTokens: CHUNK_PARAMS.maxChunkTokens },
    { label: `2 hosts × ${Math.floor(physical / 2)} threads, ${CHUNK_PARAMS.maxChunkTokens} tokens`, hosts: 2, threads: Math.floor(physical / 2), maxTokens: CHUNK_PARAMS.maxChunkTokens },
    { label: `1 host, ${physical - 1} threads, 256 tokens`, hosts: 1, threads: physical - 1, maxTokens: 256 },
  ];
  const rows = [];
  for (const c of configs) {
    const chunksPerSec = await run(texts, c);
    log(c.label, chunksPerSec);
    rows.push({ ...c, chunksPerSec });
  }
  const results = fs.existsSync(RESULTS) ? JSON.parse(fs.readFileSync(RESULTS, 'utf8')) : {};
  results.tuning = { model: MODEL, chunks: N, rows };
  fs.writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
  log('wrote', RESULTS);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
