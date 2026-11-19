// SEMRET-001 recall and indexing-speed bench (AC1-AC3).
//
//   node scripts/spikes/semret-001/bench.mjs [--only id,id]
//
// Models are read from SEMRET001_MODELS_DIR (default
// %LOCALAPPDATA%\semret-001-models) and SHA-256-checked first. For each
// candidate the bench forks embedHost.mjs (CPU only), embeds the fixture
// chunks and the questions, and records recall@k. It then embeds this repo's
// src/ as distractors (realistic code, so also the speed corpus) and records
// recall again plus chunks/sec. The lexical leg (Epic 10 retrieve()) runs on
// the same two corpora. Results are merged into results.json.
import { fork } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { INFERENCE_MSG } from '../../../src/shared/inferenceProtocol.js';
import { CANDIDATES, NOT_RUN } from './candidates.mjs';
import { CHUNK_PARAMS, embedText } from './chunker.mjs';
import { chunkCorpus, loadCorpus, loadFixture, runLexicalLeg } from './fixture.mjs';
import { EMBED_OP } from './embedHost.mjs';
import { extrapolateIndexing, hitRank, meanReciprocalRank, recallTable, rrfFuse, summariseMs, topK } from './vectorMath.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const RESULTS = path.join(here, 'results.json');
const MODELS_DIR = process.env.SEMRET001_MODELS_DIR ?? path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'semret-001-models');
const BATCH = 32;
const K = 10;
const TARGET_LINES = 100_000;

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].split(',') : null;

const round = (x, d = 3) => Math.round(x * 10 ** d) / 10 ** d;
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

function sha256File(file) {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(1 << 22);
  let n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  fs.closeSync(fd);
  return h.digest('hex');
}

function startHost() {
  const child = fork(path.join(here, 'embedHost.mjs'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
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

async function embedAll(host, texts, onProgress) {
  const vectors = [];
  const tokens = [];
  let truncated = 0;
  let ms = 0;
  for (let i = 0; i < texts.length; i += BATCH) {
    const r = await host.call(EMBED_OP.EMBED, { texts: texts.slice(i, i + BATCH), maxTokens: CHUNK_PARAMS.maxChunkTokens });
    vectors.push(...r.vectors);
    tokens.push(...r.tokens);
    truncated += r.truncated;
    ms += r.ms;
    onProgress?.(vectors.length);
  }
  return { vectors, tokens, truncated, ms };
}

function toMatrix(vectors, dims) {
  const m = new Float32Array(vectors.length * dims);
  vectors.forEach((v, i) => m.set(v, i * dims));
  return m;
}

function rankAll(questions, qVecs, matrix, dims, chunks, fixture) {
  const lists = [];
  const ranks = questions.map((q, i) => {
    const top = topK(matrix, dims, qVecs[i], K).map((t) => chunks[t.index]);
    lists.push(top);
    return hitRank(top, fixture.targetRange(q));
  });
  return { ranks, lists };
}

function readResults() {
  return fs.existsSync(RESULTS) ? JSON.parse(fs.readFileSync(RESULTS, 'utf8')) : {};
}

async function main() {
  await ensureGrammarsLoaded();
  const fixture = loadFixture(path.join(root, 'tests/fixtures/semantic'));
  const distractors = loadCorpus(path.join(root, 'src'), 'distractor/src/');
  const fixtureChunks = chunkCorpus(fixture.files);
  const distractorChunks = chunkCorpus(distractors);
  const allChunks = [...fixtureChunks, ...distractorChunks];
  const distractorLines = distractors.reduce((n, f) => n + f.content.split('\n').length, 0);
  log(`fixture ${fixture.files.length} files ${fixtureChunks.length} chunks; distractors ${distractors.length} files ${distractorLines} lines ${distractorChunks.length} chunks`);

  const lexFixture = runLexicalLeg(fixture, { k: K });
  const lexAll = runLexicalLeg(fixture, { k: K, extraFiles: distractors });

  const results = readResults();
  results.spike = 'SEMRET-001';
  results.measuredAt = new Date().toISOString();
  results.machine = {
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0]?.model?.trim(),
    logicalCores: os.cpus().length,
    totalMemGb: round(os.totalmem() / 1024 ** 3, 1),
    node: process.version,
    nodeLlamaCpp: JSON.parse(fs.readFileSync(path.join(root, 'node_modules/node-llama-cpp/package.json'), 'utf8')).version,
  };
  results.chunkParams = CHUNK_PARAMS;
  results.fixture = {
    questions: fixture.questions.length,
    files: fixture.files.length,
    chunks: fixtureChunks.length,
    distractorFiles: distractors.length,
    distractorLines,
    distractorChunks: distractorChunks.length,
    k: K,
  };
  results.lexical = {
    questions: fixture.questions.length,
    recall: { fixture: recallTable(lexFixture.ranks), withDistractors: recallTable(lexAll.ranks) },
    mrr: { fixture: round(meanReciprocalRank(lexFixture.ranks)), withDistractors: round(meanReciprocalRank(lexAll.ranks)) },
    misses: fixture.questions.filter((_, i) => lexAll.ranks[i] === null || lexAll.ranks[i] > 5).map((q) => q.id),
    queryMs: summariseMs(lexAll.ms),
  };
  log('lexical recall', results.lexical.recall);

  results.candidates = (results.candidates ?? []).filter((c) => CANDIDATES.some((x) => x.id === c.id));
  for (const cand of CANDIDATES) {
    if (only && !only.includes(cand.id)) continue;
    const file = path.join(MODELS_DIR, cand.filename);
    if (!fs.existsSync(file)) {
      log(`skip ${cand.id}: ${file} missing`);
      continue;
    }
    const sha = sha256File(file);
    if (sha !== cand.sha256) throw new Error(`${cand.id}: sha256 ${sha} does not match ${cand.sha256}`);
    log(`== ${cand.id}`);
    const host = startHost();
    try {
      await host.ready;
      const info = await host.call(EMBED_OP.LOAD, { modelPath: file, options: { contextSize: 2048 } });
      log('loaded', info);
      if (info.dims !== cand.dims) throw new Error(`${cand.id}: dims ${info.dims} != ${cand.dims}`);
      const rssBefore = process.memoryUsage().rss;

      const qEmb = await embedAll(host, fixture.questions.map((q) => cand.queryPrefix + q.question));
      const fEmb = await embedAll(host, fixtureChunks.map((c) => embedText(c, cand.docPrefix)));
      const t0 = performance.now();
      const dEmb = await embedAll(host, distractorChunks.map((c) => embedText(c, cand.docPrefix)), (n) => {
        if (n % 512 === 0) log(`  ${n}/${distractorChunks.length}`);
      });
      const wallMs = performance.now() - t0;

      const fixtureOnly = rankAll(fixture.questions, qEmb.vectors, toMatrix(fEmb.vectors, cand.dims), cand.dims, fixtureChunks, fixture);
      const withD = rankAll(
        fixture.questions,
        qEmb.vectors,
        toMatrix([...fEmb.vectors, ...dEmb.vectors], cand.dims),
        cand.dims,
        allChunks,
        fixture,
      );
      const hybridRanks = fixture.questions.map((q, i) => hitRank(rrfFuse([withD.lists[i], lexAll.lists[i]]).slice(0, K), fixture.targetRange(q)));

      const chunksPerSec = distractorChunks.length / (wallMs / 1000);
      const totalTokens = dEmb.tokens.reduce((a, b) => a + b, 0);
      const entry = {
        id: cand.id,
        host: { gpu: info.gpu, threads: info.threads, contextSize: info.contextSize, loadMs: info.loadMs, dims: info.dims },
        recall: {
          fixture: recallTable(fixtureOnly.ranks),
          withDistractors: recallTable(withD.ranks),
          hybridWithDistractors: recallTable(hybridRanks),
        },
        mrr: {
          fixture: round(meanReciprocalRank(fixtureOnly.ranks)),
          withDistractors: round(meanReciprocalRank(withD.ranks)),
          hybridWithDistractors: round(meanReciprocalRank(hybridRanks)),
        },
        ranks: Object.fromEntries(fixture.questions.map((q, i) => [q.id, withD.ranks[i]])),
        foundWhereLexicalMissed: fixture.questions
          .filter((_, i) => (lexAll.ranks[i] === null || lexAll.ranks[i] > 5) && withD.ranks[i] !== null && withD.ranks[i] <= 5)
          .map((q) => q.id),
        speed: {
          corpus: 'this repo src/ (distractors)',
          chunks: distractorChunks.length,
          wallMs: Math.round(wallMs),
          chunksPerSec: round(chunksPerSec, 1),
          tokensPerSec: Math.round(totalTokens / (wallMs / 1000)),
          meanTokensPerChunk: round(totalTokens / distractorChunks.length, 1),
          truncatedChunks: dEmb.truncated,
          extrapolated100kLines: (() => {
            const e = extrapolateIndexing({ chunksPerSec, chunks: distractorChunks.length, lines: distractorLines, targetLines: TARGET_LINES });
            return { ...e, chunksPerLine: round(e.chunksPerLine, 4), estimatedSeconds: Math.round(e.estimatedSeconds) };
          })(),
        },
        mainRssDeltaMb: round((process.memoryUsage().rss - rssBefore) / 1024 ** 2, 1),
      };
      log(JSON.stringify({ recall: entry.recall, speed: entry.speed }));
      results.candidates = results.candidates.filter((c) => c.id !== cand.id).concat(entry);
      fs.writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
      await host.call(EMBED_OP.UNLOAD);
    } finally {
      host.kill();
    }
  }
  results.candidates.sort((a, b) => CANDIDATES.findIndex((c) => c.id === a.id) - CANDIDATES.findIndex((c) => c.id === b.id));
  results.licences = [
    ...CANDIDATES.map((c) => ({ id: c.id, licence: c.licence, licenceUrl: c.licenceUrl, redistributable: c.redistributable, publisher: c.publisher })),
    ...NOT_RUN.map((c) => ({ id: c.id, licence: c.licence, notRun: c.reason })),
  ];
  fs.writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
  log('wrote', RESULTS);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
