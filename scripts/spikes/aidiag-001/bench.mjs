// AIDIAG-001 spike bench: domain-map and C4 generation with the default
// embedded model (Qwen2.5-Coder 3B Q4_K_M) through the existing inference
// host and client, CPU only. Throwaway; not wired into the app.
//
//   node scripts/spikes/aidiag-001/bench.mjs --repo <path> --user-data <dir> [--quick]
//
// The repo must have been analysed into <dir> first (analyse.mjs). Per run it
// times four steps:
//   skeleton    read the module graph, infra nodes and direct packages from
//               insight.db and build + cap the skeleton
//   prompt      build the chat messages and count prompt tokens (the model's
//               own tokenizer over the ChatML text the host feeds it)
//   generation  client.generate() until the host's result arrives (prompt
//               evaluation + decoding + IPC), with the JSON schema as grammar
//   parse       JSON.parse and the id / coverage check
// and records prompt / output tokens, time to first token, throughput and
// whether the JSON parsed first time. Writes results.json next to this file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { fork as forkChild, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInferenceClient } from '../../../src/main/ai/inferenceClient.js';
import { openInsightDb } from '../../../src/shared/db/insightDb.js';
import { buildDomainSkeleton, buildC4Skeleton, capSkeleton, skeletonInputsFromDb, SPIKE_KNOWN_EXTERNALS } from './skeleton.mjs';
import { buildDiagramMessages, outputSchemaFor } from './prompt.mjs';
import { parseDiagramOutput } from './parse.mjs';
import { summariseRuns } from './metrics.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODEL_FILE = 'qwen2.5-coder-3b-instruct-q4_k_m.gguf';
const MAX_OUTPUT_TOKENS = 2048;

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

function findModel() {
  const local = process.env.LOCALAPPDATA ?? os.homedir();
  const appData = process.env.APPDATA ?? os.homedir();
  return [
    process.env.INSIGHT_LLM_MODEL_PATH,
    path.join(appData, 'ombuto-codebase-insight', 'models', MODEL_FILE),
    path.join(process.env.ASK001_MODELS_DIR ?? path.join(local, 'ombuto-insight-spike', 'models'), MODEL_FILE),
  ]
    .filter(Boolean)
    .find((p) => fs.existsSync(p));
}

function nodeFork(env) {
  const child = forkChild(path.join(here, 'benchHost.mjs'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ...env } });
  const w = new EventEmitter();
  child.on('message', (m) => w.emit('message', m));
  child.on('exit', (code) => w.emit('exit', code));
  w.postMessage = (m) => child.connected && child.send(m);
  w.kill = () => child.kill();
  w.pid = child.pid;
  return w;
}

/** Qwen2.5 ChatML, as node-llama-cpp's QwenChatWrapper renders it for a fresh session. */
function chatMl(messages) {
  return `${messages.map((m) => `<|im_start|>${m.role}\n${m.content}<|im_end|>\n`).join('')}<|im_start|>assistant\n`;
}

// "full" is the AC series: the 40 largest modules of the bench repo (it has 58).
// "all" is every module. mN caps modules at N; -iN also caps infra nodes.
const SERIES_FULL = [
  { kind: 'domain', label: 'm10', maxModules: 10, runs: 2 },
  { kind: 'domain', label: 'm20', maxModules: 20, runs: 2 },
  { kind: 'domain', label: 'm30', maxModules: 30, runs: 2 },
  { kind: 'domain', label: 'full', maxModules: 40, runs: 3 },
  { kind: 'domain', label: 'all', maxModules: Infinity, runs: 3 },
  { kind: 'domain', label: 'full-nogrammar', maxModules: 40, runs: 3, format: 'text' },
  { kind: 'c4', label: 'm10', maxModules: 10, runs: 2 },
  { kind: 'c4', label: 'm20', maxModules: 20, runs: 2 },
  { kind: 'c4', label: 'm20-i8', maxModules: 20, maxInfraNodes: 8, runs: 2 },
  { kind: 'c4', label: 'full', maxModules: 40, runs: 3 },
  { kind: 'c4', label: 'all', maxModules: Infinity, runs: 2 },
];
const SERIES_QUICK = [
  { kind: 'domain', label: 'full', maxModules: 40, runs: 1 },
  { kind: 'c4', label: 'full', maxModules: 40, runs: 1 },
];

async function main() {
  const repoPath = path.resolve(arg('repo') ?? '.');
  const userDataPath = path.resolve(arg('user-data'));
  const quick = process.argv.includes('--quick');
  const only = arg('only');
  const contextSize = Number(arg('context', '8192'));
  const modelPath = findModel();
  if (!modelPath) throw new Error(`${MODEL_FILE} not found`);
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim();
  let series = quick ? SERIES_QUICK : SERIES_FULL;
  if (only) series = series.filter((s) => only.split(',').includes(`${s.kind}:${s.label}`));

  // The model's tokenizer, vocabulary only, for exact prompt token counts.
  const { getLlama } = await import('node-llama-cpp');
  const tokLlama = await getLlama({ gpu: false, build: 'never' });
  const vocab = await tokLlama.loadModel({ modelPath, vocabOnly: true });
  const countTokens = (text) => vocab.tokenize(text, true).length;

  const freeMemAtStart = os.freemem();
  const client = createInferenceClient({ fork: () => nodeFork({ AIDIAG001_FREE_MEM_BYTES: String(16 * 1024 ** 3) }) });
  const loadT0 = performance.now();
  const loaded = await client.load(modelPath, { cpuOnly: true, contextSize, modelContextLength: 32768 });
  const loadMs = Math.round(performance.now() - loadT0);
  console.error(`loaded in ${loadMs} ms: gpu=${loaded.gpu} context=${loaded.contextSize} threads=${loaded.threads}`);
  // Warm-up, so the first measured run doesn't pay one-off costs.
  await client.generate([{ role: 'user', content: 'Reply with {}' }], { maxTokens: 8, format: 'json' }).result;

  const db = openInsightDb(repoPath, { userDataPath, readonly: true });
  const results = [];
  let nonce = 0; // makes every prompt distinct from its first line, so no run reuses the host's cached prefix
  try {
    for (const s of series) {
      const runs = [];
      for (let i = 0; i < s.runs; i += 1) {
        const t0 = performance.now();
        const inputs = skeletonInputsFromDb(db, headSha);
        const full = s.kind === 'domain' ? buildDomainSkeleton(inputs) : buildC4Skeleton({ ...inputs, knownExternals: SPIKE_KNOWN_EXTERNALS });
        const skeleton = capSkeleton(full, { maxModules: s.maxModules, maxInfraNodes: s.maxInfraNodes ?? Infinity });
        const t1 = performance.now();
        nonce += 1;
        const messages = buildDiagramMessages(skeleton, { nonce });
        const format = s.format ?? outputSchemaFor(skeleton);
        const promptTokens = countTokens(chatMl(messages));
        const t2 = performance.now();
        let gen;
        let genError = null;
        try {
          gen = await client.generate(messages, { format, maxTokens: MAX_OUTPUT_TOKENS, temperature: 0 }).result;
        } catch (err) {
          genError = err.message;
          gen = { text: '', tokenCount: 0, firstTokenMs: null, durationMs: Math.round(performance.now() - t2) };
        }
        const t3 = performance.now();
        const parsed = parseDiagramOutput(gen.text, skeleton);
        const t4 = performance.now();
        const outputTokens = gen.text ? countTokens(gen.text) : 0;
        const decodeMs = gen.durationMs - (gen.firstTokenMs ?? gen.durationMs);
        const run = {
          steps: {
            skeletonMs: Math.round(t1 - t0),
            promptMs: Math.round(t2 - t1),
            generationMs: Math.round(t3 - t2),
            parseMs: Math.round((t4 - t3) * 10) / 10,
          },
          elements: { modules: skeleton.elements.filter((e) => e.kind === 'module').length, infra: skeleton.elements.filter((e) => e.kind === 'infra').length, externals: skeleton.elements.filter((e) => e.kind === 'external').length, edges: skeleton.edges.length },
          promptTokens,
          outputTokens,
          firstTokenMs: gen.firstTokenMs,
          promptTokensPerSec: gen.firstTokenMs ? Math.round((promptTokens / gen.firstTokenMs) * 1000 * 10) / 10 : null,
          genTokensPerSec: decodeMs > 0 ? Math.round(((outputTokens - 1) / decodeMs) * 1000 * 10) / 10 : null,
          hitMaxTokens: outputTokens >= MAX_OUTPUT_TOKENS - 1,
          parsedFirstTime: parsed.parsed,
          parseError: parsed.error ?? genError,
          groups: parsed.groups,
          unknownIds: parsed.unknownIds,
          duplicateMembers: parsed.duplicateMembers,
          unlistedGroups: parsed.unlistedGroups,
          coverage: Math.round(parsed.coverage * 1000) / 1000,
          ...(i === 0 ? { output: gen.text } : {}),
        };
        runs.push(run);
        console.error(`${s.kind}:${s.label} run ${i + 1}: ${JSON.stringify({ ...run, output: undefined })}`);
      }
      results.push({ kind: s.kind, label: s.label, maxModules: Number.isFinite(s.maxModules) ? s.maxModules : null, maxInfraNodes: s.maxInfraNodes ?? null, format: s.format ?? 'schema', cpuOnly: true, runs, summary: summariseRuns(runs) });
    }
  } finally {
    db.close();
    client.dispose();
    await vocab.dispose();
    await tokLlama.dispose();
  }

  const out = {
    ticket: 'AIDIAG-001',
    date: new Date().toISOString(),
    repo: { name: path.basename(repoPath), headSha },
    model: MODEL_FILE,
    host: { gpu: loaded.gpu, cpuOnly: true, contextSize: loaded.contextSize, threads: loaded.threads, loadMs },
    machine: {
      cpu: os.cpus()[0]?.model ?? null,
      logicalCores: os.cpus().length,
      totalMemGiB: Math.round((os.totalmem() / 1024 ** 3) * 10) / 10,
      freeMemGiBAtStart: Math.round((freeMemAtStart / 1024 ** 3) * 10) / 10,
      platform: `${process.platform} ${os.release()}`,
      node: process.version,
    },
    maxOutputTokens: MAX_OUTPUT_TOKENS,
    series: results,
  };
  const file = path.join(here, quick ? 'results.quick.json' : only ? 'results.partial.json' : 'results.json');
  fs.writeFileSync(file, `${JSON.stringify(out, null, 2)}\n`);
  console.error(`wrote ${file}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
