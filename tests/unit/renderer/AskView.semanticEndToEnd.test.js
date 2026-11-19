// @vitest-environment happy-dom
// SEMRET-008 AC8 (epic 16 §9): end to end on a fixture repo with vectors. The
// SEMRET-001 fixture repo (tests/fixtures/semantic/repo) is seeded into a temp
// insight.db with one vector per file plus one for the target function. The
// real Ask graph runs behind a stubbed preload bridge, with a deterministic
// embedder standing in for the inference host and a stub model that cites the
// target. The paraphrased question finds scheduleChargeAttempt() by meaning,
// which the lexical leg misses, and the Ask screen shows the citation with the
// "Found by meaning" marker.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AskView from '../../../src/renderer/views/AskView.vue';
import { runAsk } from '../../../src/main/ai/askGraph.js';
import { clearVectorCache } from '../../../src/main/ai/semanticRetrieval.js';
import { createGenerationStream } from '../../../src/main/ai/providers/provider.js';
import { encodeVector } from '../../../src/shared/vectorBlob.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const REPO = path.join(ROOT, 'tests/fixtures/semantic/repo');
const MODEL = 'jina-embeddings-v2-base-code-q8_0';
const QUESTION = 'Where do we retry failed payments?';
const TARGET = { path: 'src/billing/charges.js', name: 'scheduleChargeAttempt' };
const LLM = 'qwen2.5-coder-3b-instruct-q4_k_m';

function fixtureFiles() {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else out.push({ path: path.relative(REPO, full).split(path.sep).join('/'), content: fs.readFileSync(full, 'utf8') });
    }
  };
  walk(REPO);
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

/** The target function's line range: its declaration to the first closing brace at column 0. */
function targetRange(content) {
  const lines = content.split('\n');
  const start = lines.findIndex((l) => l.includes(`function ${TARGET.name}`)) + 1;
  const end = lines.findIndex((l, i) => i >= start && /^}/.test(l)) + 1;
  return { start, end };
}

const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

function seedVectors(db, files) {
  const insert = db.prepare(
    `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
     VALUES (?, ?, ?, ?, ?, ?, ?, 3, ?)`,
  );
  for (const f of files) {
    const lines = f.content.split('\n').length;
    if (f.path === TARGET.path) {
      const r = targetRange(f.content);
      insert.run(sha(f.path), f.path, r.start, r.end, TARGET.name, 'function', MODEL, encodeVector([1, 0, 0]));
    } else {
      insert.run(sha(f.path), f.path, 1, Math.max(1, lines - 1), null, 'window', MODEL, encodeVector([0, 1, 0]));
    }
  }
}

function citingProvider(reply) {
  return {
    describe: () => ({ provider: 'embedded', model: LLM, badge: 'Local · Embedded' }),
    generate: () => createGenerationStream(async (push) => {
      push(reply);
      return { provider: 'embedded', model: LLM, text: reply, cancelled: false };
    }),
  };
}

const MODES = {
  repoOpen: true, semanticSearchEnabled: true, embeddingModel: { id: MODEL, name: 'jina', state: 'ready' },
  modelDownloaded: true, vectorsPresent: true, savedDefaultMode: null, defaultMode: 'hybrid',
  modes: { lexical: { available: true, reason: null }, semantic: { available: true, reason: null }, hybrid: { available: true, reason: null } },
};

let pinia;
let wrapper;
let t;
let files;
let range;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  clearVectorCache();
  t = makeTempDb();
  files = fixtureFiles();
  seedCommit(t.db, { commitSha: COMMIT_A, files });
  seedVectors(t.db, files);
  range = targetRange(files.find((f) => f.path === TARGET.path).content);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
  t.cleanup();
});

function makeBridge() {
  let listeners = [];
  let n = 0;
  const reply = `Failed payments are retried by scheduling another charge attempt [${TARGET.path}:${range.start}-${range.end}].`;
  // The question's vector points at the target chunk; a deterministic stand-in for the embedding model.
  const embed = vi.fn(async (texts) => texts.map(() => Float32Array.from([1, 0, 0])));
  const runs = [];
  const runOne = (requestId, retrievalMode) => {
    const p = runAsk({
      db: t.db, commitSha: COMMIT_A, tokenBudget: 3000, question: QUESTION, provider: citingProvider(reply),
      retrievalMode, semantic: { embed, modelId: MODEL },
      onEvent: (ev) => listeners.forEach((l) => l({ ...ev, requestId })),
    });
    runs.push(p);
    return p;
  };
  const b = {
    runs,
    ask: {
      start: vi.fn(async (req) => {
        const requestId = `r${++n}`;
        const mode = req.retrievalMode ?? MODES.defaultMode;
        setTimeout(() => runOne(requestId, mode), 0);
        return { ok: true, requestId, retrievalMode: mode };
      }),
      again: vi.fn(async (req) => {
        const requestId = `r${++n}`;
        setTimeout(() => runOne(requestId, req.retrievalMode), 0);
        return { ok: true, requestId, retrievalMode: req.retrievalMode, sourceAnswerId: req.answerId };
      }),
      cancel: vi.fn(async () => true),
      history: vi.fn(async () => []),
      retrievalModes: vi.fn(async () => MODES),
      onEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/m', totalMemBytes: 16 * 1024 ** 3, activeModelId: LLM, models: [{ id: LLM, name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', state: 'ready', active: true, default: true }] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: { settings: vi.fn(async () => ({ activeProvider: 'embedded', ollama: {}, cpuOnly: false })) },
    files: { content: vi.fn(async (p) => ({ path: p, language: 'javascript', content: files.find((f) => f.path === p)?.content ?? null })) },
  };
  window.insight = b;
  return b;
}

const CodeViewStub = { name: 'CodeView', props: ['code', 'start', 'variant', 'hlA', 'hlB', 'hlKey', 'language'], template: '<pre></pre>' };
const q = (sel, root = wrapper) => root.find(`[data-test="${sel}"]`);
const qa = (sel, root = wrapper) => root.findAll(`[data-test="${sel}"]`);

async function settle(b) {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
    await Promise.all(b.runs);
    await flushPromises();
  }
}

describe('Ask screen end to end on the semantic fixture repo (SEMRET-008 AC8)', () => {
  it('a paraphrased question cites a function the lexical leg misses, with the semantic marker shown', async () => {
    const b = makeBridge();
    wrapper = mount(AskView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } } });
    await flushPromises();

    // Lexical first: the lexical leg alone doesn't retrieve the target function.
    await wrapper.find('[data-test="ask-mode-seg"][data-mode="lexical"]').trigger('click');
    await q('ask-input').setValue(QUESTION);
    await q('ask-send').trigger('click');
    await settle(b);
    const lexical = await b.runs[0];
    expect(lexical.status).toBe('done');
    expect(lexical.retrievalMode).toBe('lexical');
    const overlapsTarget = (s) => s.path === TARGET.path && s.startLine <= range.end && range.start <= s.endLine;
    expect(lexical.snippets.some(overlapsTarget)).toBe(false);
    expect(q('ask-mode-chip').text()).toBe('Lexical');
    expect(qa('ask-semantic-marker')).toHaveLength(0);

    // Ask again with Semantic: the same question finds it by meaning.
    const again = qa('ask-again').find((a) => a.attributes('data-mode') === 'semantic');
    await again.trigger('click');
    await settle(b);
    const semantic = await b.runs[1];
    expect(semantic.status).toBe('done');
    expect(semantic.retrievalMode).toBe('semantic');
    expect(semantic.snippets.some(overlapsTarget)).toBe(true);
    const cite = semantic.citations.find((c) => c.path === TARGET.path);
    expect(cite).toMatchObject({ isValid: true, startLine: range.start, endLine: range.end });
    expect(cite.leg).toContain('semantic');

    const answers = qa('ask-answer', q('ask-compare'));
    expect(answers.map((a) => q('ask-mode-chip', a).text())).toEqual(['Lexical', 'Semantic']);
    const chip = qa('ask-cite', answers[1]).find((c) => c.text().includes(`charges.js:${range.start}–${range.end}`));
    expect(chip).toBeTruthy();
    const marker = q('ask-semantic-marker', chip);
    expect(marker.classes()).toContain('mdi-vector-link');
    expect(marker.attributes('title')).toBe('Found by meaning');
    expect(qa('ask-semantic-marker', answers[0])).toHaveLength(0);
  });
});
