// SEMRET-001 spike (epic 16, ticket 1). The bench code under
// scripts/spikes/semret-001/ is not wired into the app. These tests cover what
// runs without a model: the paraphrase fixture, the chunker, the vector maths,
// the embed-host protocol (driven with a fake node-llama-cpp), the lexical
// baseline on the real Epic 10 retrieve(), and the shape of the recorded
// results and decision record.
import { describe, it, expect, beforeAll } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSource } from '../../../src/worker/parse/extractSymbols.js';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { languageForPath } from '../../../src/shared/files/languageByExtension.js';
import { extractTerms } from '../../../src/main/ai/retrieval.js';
import { INFERENCE_MSG } from '../../../src/shared/inferenceProtocol.js';
import { CHUNK_PARAMS, chunkSource, embedText } from '../../../scripts/spikes/semret-001/chunker.mjs';
import {
  normalise,
  topK,
  quantiseInt8,
  cosineInt8,
  hitRank,
  recallAtK,
  meanReciprocalRank,
  extrapolateIndexing,
  rrfFuse,
} from '../../../scripts/spikes/semret-001/vectorMath.mjs';
import { attachEmbedHost, EMBED_OP } from '../../../scripts/spikes/semret-001/embedHost.mjs';
import { CANDIDATES } from '../../../scripts/spikes/semret-001/candidates.mjs';
import { loadFixture, runLexicalLeg } from '../../../scripts/spikes/semret-001/fixture.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FIXTURE_DIR = path.join(root, 'tests/fixtures/semantic');
const RESULTS_PATH = path.join(root, 'scripts/spikes/semret-001/results.json');
const EPIC_PATH = path.join(root, 'docs/Epics/epic_16_SEMANTIC_RETRIEVAL.md');

const nameParts = (name) => extractTerms(name).filter((t) => t.length >= 3);
const sharesStem = (a, b) => a === b || (a.length >= 5 && b.length >= 5 && a.slice(0, 5) === b.slice(0, 5));

describe('paraphrase fixture (AC2)', () => {
  let fixture;
  beforeAll(async () => {
    await ensureGrammarsLoaded();
    fixture = loadFixture(FIXTURE_DIR);
  });

  it('has at least 30 questions over at least 10 files in several languages', () => {
    expect(fixture.questions.length).toBeGreaterThanOrEqual(30);
    expect(fixture.files.length).toBeGreaterThanOrEqual(10);
    const langs = new Set(fixture.files.map((f) => languageForPath(f.path)));
    expect(langs.size).toBeGreaterThanOrEqual(4);
  });

  it('every fixture file parses, and every target is a symbol the parser reports', () => {
    for (const f of fixture.files) {
      const r = parseSource({ language: languageForPath(f.path), text: f.content, quality: false });
      expect(r.status, `${f.path}: ${r.error}`).toBe('parsed');
    }
    for (const q of fixture.questions) {
      const target = fixture.targetRange(q);
      expect(target, `${q.id}: ${q.target.path} ${q.target.name}`).not.toBeNull();
      expect(target.endLine).toBeGreaterThanOrEqual(target.startLine);
    }
  });

  it('no question uses a word from its target symbol name (it is a paraphrase)', () => {
    for (const q of fixture.questions) {
      const words = extractTerms(q.question);
      for (const part of nameParts(q.target.name)) {
        const clash = words.find((w) => sharesStem(w, part));
        expect(clash, `${q.id} uses "${clash}" from ${q.target.name}`).toBeUndefined();
      }
    }
  });

  it('question ids are unique', () => {
    const ids = fixture.questions.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('chunker (AC6 chunk parameters)', () => {
  beforeAll(() => ensureGrammarsLoaded());

  const symbols = (text, language) => parseSource({ language, text, quality: false }).symbols;

  it('makes one chunk per outermost symbol that fits, and covers the rest with line windows', () => {
    const text = [
      "import x from 'x';",
      "import y from 'y';",
      "import z from 'z';",
      '',
      'export function a() {',
      '  return 1;',
      '}',
      '',
      'export class B {',
      '  m() { return 2; }',
      '  n() { return 3; }',
      '}',
      '',
    ].join('\n');
    const chunks = chunkSource({ path: 'src/a.js', text, symbols: symbols(text, 'javascript') });
    const sym = chunks.filter((c) => c.kind !== 'window');
    expect(sym.map((c) => c.name)).toEqual(['a', 'B']);
    expect(sym[0]).toMatchObject({ startLine: 5, endLine: 7 });
    expect(sym[1]).toMatchObject({ startLine: 9, endLine: 12 });
    const win = chunks.filter((c) => c.kind === 'window');
    expect(win).toHaveLength(1);
    expect(win[0]).toMatchObject({ startLine: 1, endLine: 3 });
    for (const c of chunks) expect(c.path).toBe('src/a.js');
  });

  it('splits a file without symbols into overlapping fixed-size windows', () => {
    const n = CHUNK_PARAMS.windowLines * 2 + 5;
    const text = Array.from({ length: n }, (_, i) => `line ${i + 1}`).join('\n');
    const chunks = chunkSource({ path: 'README.md', text, symbols: [] });
    expect(chunks.every((c) => c.kind === 'window')).toBe(true);
    expect(chunks[0]).toMatchObject({ startLine: 1, endLine: CHUNK_PARAMS.windowLines });
    expect(chunks[1].startLine).toBe(CHUNK_PARAMS.windowLines - CHUNK_PARAMS.windowOverlap + 1);
    expect(chunks.at(-1).endLine).toBe(n);
    for (const c of chunks) expect(c.endLine - c.startLine + 1).toBeLessThanOrEqual(CHUNK_PARAMS.windowLines);
  });

  it('descends into a symbol that is too long, and windows a long leaf', () => {
    const body = Array.from({ length: CHUNK_PARAMS.maxSymbolLines + 10 }, (_, i) => `  const v${i} = ${i};`);
    const text = ['function big() {', ...body, '}', ''].join('\n');
    const chunks = chunkSource({ path: 'src/big.js', text, symbols: symbols(text, 'javascript') });
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(c.endLine - c.startLine + 1).toBeLessThanOrEqual(CHUNK_PARAMS.maxSymbolLines);
      expect(c.name).toBe('big');
    }
    expect(chunks[0].startLine).toBe(1);
    expect(chunks.at(-1).endLine).toBe(body.length + 2);
  });

  it('skips blank-only gaps and tiny gaps', () => {
    const text = ['function a() {', '  return 1;', '}', '', '', 'function b() {', '  return 2;', '}', ''].join('\n');
    const chunks = chunkSource({ path: 'src/ab.js', text, symbols: symbols(text, 'javascript') });
    expect(chunks.map((c) => c.kind)).not.toContain('window');
  });

  it('the embedded text carries the path and symbol name above the code', () => {
    const t = embedText({ path: 'src/a.js', kind: 'function', name: 'a', startLine: 1, endLine: 1, text: 'function a() {}' });
    expect(t.split('\n')[0]).toContain('src/a.js');
    expect(t).toContain('a');
    expect(t.endsWith('function a() {}')).toBe(true);
  });
});

describe('vector maths (AC2, AC3, AC4)', () => {
  it('normalise gives unit vectors and topK ranks by cosine', () => {
    const dims = 3;
    const rows = [normalise([1, 0, 0]), normalise([0, 1, 0]), normalise([1, 1, 0])];
    const matrix = new Float32Array(rows.length * dims);
    rows.forEach((r, i) => matrix.set(r, i * dims));
    const q = normalise([2, 1, 0]);
    expect(Math.hypot(...q)).toBeCloseTo(1, 6);
    const top = topK(matrix, dims, q, 2);
    expect(top.map((t) => t.index)).toEqual([2, 0]);
    expect(top[0].score).toBeGreaterThan(top[1].score);
  });

  it('int8 quantisation keeps cosine close to float', () => {
    const a = normalise(Array.from({ length: 64 }, (_, i) => Math.sin(i)));
    const b = normalise(Array.from({ length: 64 }, (_, i) => Math.sin(i + 0.3)));
    const exact = a.reduce((s, x, i) => s + x * b[i], 0);
    const qa = quantiseInt8(a);
    const qb = quantiseInt8(b);
    expect(qa.values).toBeInstanceOf(Int8Array);
    expect(cosineInt8(qa, qb)).toBeCloseTo(exact, 2);
  });

  it('hitRank finds the first result in the target file whose lines overlap the target', () => {
    const target = { path: 'src/x.js', startLine: 10, endLine: 20 };
    const ranked = [
      { path: 'src/y.js', startLine: 10, endLine: 20 },
      { path: 'src/x.js', startLine: 1, endLine: 9 },
      { path: 'src/x.js', startLine: 18, endLine: 30 },
    ];
    expect(hitRank(ranked, target)).toBe(3);
    expect(hitRank(ranked.slice(0, 2), target)).toBeNull();
  });

  it('recall@k and MRR', () => {
    const ranks = [1, 3, null, 2];
    expect(recallAtK(ranks, 1)).toBeCloseTo(0.25);
    expect(recallAtK(ranks, 3)).toBeCloseTo(0.75);
    expect(meanReciprocalRank(ranks)).toBeCloseTo((1 + 1 / 3 + 0 + 0.5) / 4);
  });

  it('reciprocal-rank fusion puts an item both lists agree on first', () => {
    const a = [{ path: 'x', startLine: 1, endLine: 2 }, { path: 'y', startLine: 1, endLine: 2 }];
    const b = [{ path: 'z', startLine: 1, endLine: 2 }, { path: 'y', startLine: 1, endLine: 2 }];
    const fused = rrfFuse([a, b]);
    expect(fused[0].path).toBe('y');
    expect(fused).toHaveLength(3);
  });

  it('fusion merges overlapping ranges in the same file', () => {
    const sem = [{ path: 'x', startLine: 10, endLine: 20 }];
    const lex = [{ path: 'q', startLine: 1, endLine: 2 }, { path: 'x', startLine: 18, endLine: 24 }];
    const fused = rrfFuse([sem, lex]);
    expect(fused[0]).toEqual({ path: 'x', startLine: 10, endLine: 24 });
    expect(fused).toHaveLength(2);
  });

  it('extrapolates indexing time to a repo size from chunks/sec and chunks per line', () => {
    const e = extrapolateIndexing({ chunksPerSec: 50, chunks: 200, lines: 4000, targetLines: 100_000 });
    expect(e.chunksPerLine).toBeCloseTo(0.05);
    expect(e.estimatedChunks).toBe(5000);
    expect(e.estimatedSeconds).toBeCloseTo(100);
  });
});

class FakePort extends EventEmitter {
  constructor() {
    super();
    this.posted = [];
  }
  postMessage(msg) {
    this.posted.push(msg);
    this.emit('posted', msg);
  }
  send(data) {
    this.emit('message', data);
  }
  waitFor(pred) {
    const hit = this.posted.find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const on = (m) => {
        if (pred(m)) {
          this.off('posted', on);
          resolve(m);
        }
      };
      this.on('posted', on);
    });
  }
}

function fakeLlama() {
  const calls = { getLlama: [], createEmbeddingContext: [] };
  const model = {
    trainContextSize: 2048,
    embeddingVectorSize: 4,
    tokenize: (text) => text.split(' ').map((_, i) => i),
    async createEmbeddingContext(opts) {
      calls.createEmbeddingContext.push(opts);
      return {
        async getEmbeddingFor(input) {
          const n = Array.isArray(input) ? input.length : 1;
          return { vector: [n, 0, 0, 0] };
        },
        dispose: async () => {},
      };
    },
    dispose: async () => {},
  };
  return {
    calls,
    getLlama: async (opts) => {
      calls.getLlama.push(opts);
      return { gpu: false, cpuMathCores: 8, loadModel: async () => model, dispose: async () => {} };
    },
  };
}

const request = (port, id, op, extra = {}) => port.send({ type: INFERENCE_MSG.REQUEST, id, op, ...extra });
const resultFor = (port, id) => port.waitFor((m) => m.id === id && (m.type === INFERENCE_MSG.RESULT || m.type === INFERENCE_MSG.ERROR));

describe('embed host protocol (AC1)', () => {
  it('loads on CPU with build never, as the Epic 10 host does, and reports dims', async () => {
    const port = new FakePort();
    const llama = fakeLlama();
    attachEmbedHost(port, { loadLlamaModule: async () => llama });
    await port.waitFor((m) => m.type === INFERENCE_MSG.READY);
    request(port, 'l1', EMBED_OP.LOAD, { modelPath: 'm.gguf', options: { contextSize: 4096 } });
    const r = await resultFor(port, 'l1');
    expect(r.type).toBe(INFERENCE_MSG.RESULT);
    expect(llama.calls.getLlama[0]).toMatchObject({ gpu: false, build: 'never' });
    expect(r.result).toMatchObject({ dims: 4, gpu: false });
    // never above the model's trained context
    expect(r.result.contextSize).toBe(2048);
    expect(r.result.threads).toBeGreaterThan(0);
  });

  it('embeds a batch, truncating each text to the token cap, and returns unit vectors', async () => {
    const port = new FakePort();
    attachEmbedHost(port, { loadLlamaModule: async () => fakeLlama() });
    request(port, 'l', EMBED_OP.LOAD, { modelPath: 'm.gguf' });
    await resultFor(port, 'l');
    request(port, 'e', EMBED_OP.EMBED, { texts: ['a b c', 'a b c d e f g'], maxTokens: 5 });
    const r = await resultFor(port, 'e');
    expect(r.type).toBe(INFERENCE_MSG.RESULT);
    expect(r.result.tokens).toEqual([3, 5]);
    expect(r.result.truncated).toBe(1);
    expect(r.result.vectors).toHaveLength(2);
    for (const v of r.result.vectors) expect(Math.hypot(...v)).toBeCloseTo(1, 6);
    expect(r.result.ms).toBeGreaterThanOrEqual(0);
  });

  it('refuses embed before load, and reports a load failure as an error', async () => {
    const port = new FakePort();
    attachEmbedHost(port, {
      loadLlamaModule: async () => ({
        getLlama: async () => {
          throw new Error('no backend');
        },
      }),
    });
    request(port, 'e', EMBED_OP.EMBED, { texts: ['x'] });
    expect((await resultFor(port, 'e')).type).toBe(INFERENCE_MSG.ERROR);
    request(port, 'l', EMBED_OP.LOAD, { modelPath: 'm.gguf' });
    const err = await resultFor(port, 'l');
    expect(err.type).toBe(INFERENCE_MSG.ERROR);
    expect(err.message).toMatch(/no backend/);
  });
});

describe('lexical baseline (AC2)', () => {
  it('runs the real Epic 10 retrieve() over the fixture and returns a rank per question', async () => {
    await ensureGrammarsLoaded();
    const fixture = loadFixture(FIXTURE_DIR);
    const lexical = runLexicalLeg(fixture, { k: 10 });
    expect(lexical.ranks).toHaveLength(fixture.questions.length);
    for (const r of lexical.ranks) expect(r === null || (r >= 1 && r <= 10)).toBe(true);
    // A question that shares words with code must be found lexically, proving the leg is wired.
    const control = runLexicalLeg(
      { ...fixture, questions: [{ id: 'c', question: 'escapeHtml entities', target: { path: 'src/util/strings.js', name: 'escapeHtml' } }] },
      { k: 10 },
    );
    expect(control.ranks[0]).not.toBeNull();
  });
});

describe('candidates and licences (AC1, AC5)', () => {
  it('lists at least two GGUF candidates, each with a pinned URL, SHA-256, dims and a licence verdict', () => {
    expect(CANDIDATES.length).toBeGreaterThanOrEqual(2);
    for (const c of CANDIDATES) {
      expect(c.url).toMatch(/^https:\/\/huggingface\.co\/.+\/resolve\/main\/.+\.gguf$/);
      expect(c.url.endsWith(c.filename)).toBe(true);
      expect(c.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(c.dims).toBeGreaterThan(0);
      expect(c.licence).toBeTruthy();
      expect(c.licenceUrl).toMatch(/^https:\/\//);
      expect(typeof c.redistributable).toBe('boolean');
    }
  });
});

describe('recorded results (AC1-AC4)', () => {
  const results = fs.existsSync(RESULTS_PATH) ? JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8')) : null;

  it('results.json exists and was measured on Windows, CPU only', () => {
    expect(results).not.toBeNull();
    expect(results.machine.platform).toBe('win32');
    expect(results.machine.cpu).toBeTruthy();
  });

  it('has recall@k, MRR and indexing speed for at least two candidates, run through the embed host on CPU', () => {
    const measured = results.candidates.filter((c) => c.recall);
    expect(measured.length).toBeGreaterThanOrEqual(2);
    for (const c of measured) {
      expect(CANDIDATES.map((x) => x.id)).toContain(c.id);
      expect(c.host).toMatchObject({ gpu: false });
      for (const k of ['1', '3', '5', '10']) expect(c.recall.fixture[k]).toBeGreaterThanOrEqual(0);
      expect(c.recall.withDistractors['5']).toBeGreaterThanOrEqual(0);
      expect(c.mrr.fixture).toBeGreaterThanOrEqual(0);
      expect(c.speed.chunksPerSec).toBeGreaterThan(0);
      expect(c.speed.extrapolated100kLines.estimatedSeconds).toBeGreaterThan(0);
    }
  });

  it('records the lexical leg on the same fixture', () => {
    expect(results.lexical.questions).toBe(results.fixture.questions);
    for (const k of ['1', '3', '5', '10']) expect(results.lexical.recall.fixture[k]).toBeGreaterThanOrEqual(0);
  });

  it('records storage per chunk and query latency for brute force and sqlite-vec at small and large sizes', () => {
    const sizes = results.vectorSearch.sizes;
    expect(Math.min(...sizes)).toBeLessThanOrEqual(10_000);
    expect(Math.max(...sizes)).toBeGreaterThanOrEqual(100_000);
    for (const n of [Math.min(...sizes), Math.max(...sizes)]) {
      const row = results.vectorSearch.rows.find((r) => r.chunks === n);
      expect(row.bruteForce.p50Ms).toBeGreaterThan(0);
      expect(row.sqliteVec.p50Ms).toBeGreaterThan(0);
      expect(row.storage.bytesPerChunk).toBeGreaterThan(0);
    }
  });

  it('states the NFR-029 verdict', () => {
    expect(['confirmed', 'revised']).toContain(results.nfr029.verdict);
    expect(results.nfr029.statement).toBeTruthy();
  });
});

describe('decision record (AC6, AC7)', () => {
  const epic = fs.readFileSync(EPIC_PATH, 'utf8');
  const results = fs.existsSync(RESULTS_PATH) ? JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8')) : {};
  const decision = results.decision;
  const chosen = CANDIDATES.find((c) => c.id === decision?.modelId);

  it('results.json names a chosen candidate and a mechanism', () => {
    expect(chosen).toBeTruthy();
    expect(chosen.redistributable).toBe(true);
    expect(['brute-force', 'sqlite-vec']).toContain(decision.vectorSearch);
  });

  it("the epic's Implementation Notes record the model URL, file, SHA-256, dims, licence, mechanism and chunk parameters", () => {
    const notes = epic.slice(epic.indexOf('## 13. Implementation Notes'));
    const record = notes.slice(notes.indexOf('SEMRET-001'));
    expect(record).toContain(chosen.url);
    expect(record).toContain(chosen.filename);
    expect(record).toContain(chosen.sha256);
    expect(record).toContain(String(chosen.dims));
    expect(record).toContain(chosen.licence);
    expect(record.toLowerCase()).toContain(decision.vectorSearch);
    for (const v of Object.values(CHUNK_PARAMS)) expect(record).toContain(String(v));
  });

  it('adds no sqlite-vec dependency; choosing it would require an approval note', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).not.toHaveProperty('sqlite-vec');
    if (decision.vectorSearch === 'sqlite-vec') expect(epic).toMatch(/approval/i);
  });
});
