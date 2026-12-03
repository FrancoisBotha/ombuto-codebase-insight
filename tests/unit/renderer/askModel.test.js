// ASK-009 (epic 10 FR-064, FR-065, FR-066): view-model helpers for the Ask
// the Codebase screen. Pure functions; AskView and the Ask store use them.
import { describe, it, expect } from 'vitest';
import {
  ASK_STARTERS,
  stepLabel,
  citationChip,
  groundingFooter,
  askErrorKind,
  shortModelName,
  approxSize,
  downloadLabel,
  modelPill,
  externalProvider,
  needsModelDownload,
  historyToMessages,
  followUps,
  fileQuestion,
} from '../../../src/renderer/lib/askModel.js';

const GIB = 1024 ** 3;
const M3B = { id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2104932800, default: true, state: 'ready', active: true };
const M15 = { id: 'qwen2.5-coder-1.5b-instruct-q4_k_m', name: 'Qwen2.5-Coder 1.5B Instruct (Q4_K_M)', sizeBytes: 1117320768, default: false, state: 'not_downloaded', active: false };

describe('askModel', () => {
  it('offers six repo-neutral starter questions', () => {
    expect(ASK_STARTERS).toHaveLength(6);
    for (const q of ASK_STARTERS) expect(q).not.toMatch(/harbor|stripe|invoice/i);
  });

  it('labels each graph node step as a thinking step', () => {
    for (const step of ['retrieving', 'prompting', 'generating', 'validating', 'retrying', 'storing']) {
      expect(stepLabel(step)).toMatch(/\w/);
    }
    expect(stepLabel('retrieving')).toMatch(/search/i);
    expect(stepLabel('generating')).toMatch(/writ/i);
    expect(stepLabel('validating')).toMatch(/citation/i);
    expect(stepLabel('something-new')).toBe('something-new');
  });

  it("labels the model-load step 'Loading model' (ASK-012)", () => {
    expect(stepLabel('loading')).toBe('Loading model');
  });

  it('builds citation chips: basename and range, invalid ones flagged with "lines not found"', () => {
    const ok = citationChip({ ordinal: 1, path: 'src/auth/session.js', startLine: 14, endLine: 23, isValid: true });
    expect(ok).toMatchObject({ label: 'session.js:14–23', tip: 'src/auth/session.js lines 14–23', valid: true });
    const one = citationChip({ ordinal: 2, path: 'a.js', startLine: 7, endLine: 7, isValid: true });
    expect(one.label).toBe('a.js:7');
    const bad = citationChip({ ordinal: 3, path: 'src/nope.js', startLine: 900, endLine: 950, isValid: false });
    expect(bad).toMatchObject({ valid: false, tip: 'lines not found' });
  });

  it('formats the grounding footer from the result, or from citations for history', () => {
    expect(groundingFooter({ filesRead: 4, linesRead: 41 })).toBe('Grounded in 4 files · 41 lines read');
    expect(groundingFooter({ filesRead: 1, linesRead: 1 })).toBe('Grounded in 1 file · 1 line read');
    const citations = [
      { path: 'a.js', startLine: 1, endLine: 10, isValid: true },
      { path: 'a.js', startLine: 20, endLine: 24, isValid: true },
      { path: 'b.js', startLine: 3, endLine: 4, isValid: true },
      { path: 'c.js', startLine: 1, endLine: 99, isValid: false },
    ];
    expect(groundingFooter({ citations })).toBe('Grounded in 2 files · 17 lines read');
  });

  it('classifies Ask errors into the screen error states', () => {
    expect(askErrorKind({ code: 'model_not_downloaded' })).toBe('no_model');
    expect(askErrorKind({ code: 'load_failed' })).toBe('load_failed');
    expect(askErrorKind({ code: 'host_start_failed' })).toBe('load_failed');
    expect(askErrorKind({ code: 'oom' })).toBe('oom');
    expect(askErrorKind({ code: 'not_reachable' })).toBe('ollama');
    expect(askErrorKind({ code: 'http_error', provider: 'ollama' })).toBe('ollama');
    expect(askErrorKind({ code: 'host_exited', message: 'The model ran out of memory' })).toBe('oom');
    expect(askErrorKind({ code: 'ask_failed' })).toBe('generic');
    expect(askErrorKind(null)).toBe('generic');
  });

  it('names and sizes models for the inline download', () => {
    expect(shortModelName(M3B.name)).toBe('Qwen2.5-Coder 3B');
    expect(approxSize(M3B.sizeBytes)).toBe('≈2 GB');
    expect(approxSize(M15.sizeBytes)).toBe('≈1 GB');
    expect(approxSize(0.4 * GIB)).toBe('≈410 MB');
    expect(downloadLabel(M3B)).toBe('Download Qwen2.5-Coder 3B (≈2 GB)');
    expect(downloadLabel(null)).toBe('Download Qwen2.5-Coder 3B (≈2 GB)');
  });

  it('builds the model pill for the active provider', () => {
    const models = { activeModelId: M3B.id, models: [M3B, M15] };
    expect(modelPill({ settings: { activeProvider: 'embedded' }, models })).toBe('Qwen2.5-Coder 3B · Local · Embedded');
    expect(modelPill({ settings: { activeProvider: 'ollama', ollama: { model: 'qwen2.5-coder:7b' } }, models })).toBe('qwen2.5-coder:7b · Local · Ollama');
    expect(modelPill({ settings: { activeProvider: 'ollama', ollama: { model: '' } }, models })).toBe('No model · Local · Ollama');
    expect(modelPill({ settings: null, models: null })).toBe('Local · Embedded');
  });

  it('names the external provider in the pill instead of the embedded model', () => {
    const models = { activeModelId: M3B.id, models: [M3B, M15] };
    expect(modelPill({ settings: { activeProvider: 'cli:codex', badge: 'Local CLI · Codex' }, models })).toBe('Local CLI · Codex');
    expect(modelPill({ settings: { activeProvider: 'openrouter', badge: 'OpenRouter', openRouter: { model: 'acme/model-x' } }, models })).toBe('acme/model-x · OpenRouter');
    expect(modelPill({ settings: { activeProvider: 'direct', badge: 'Direct API', direct: { model: 'model-y' } }, models })).toBe('model-y · Direct API');
    expect(modelPill({ settings: { activeProvider: 'ollama', badge: 'Remote · Ollama', ollama: { model: 'llama', remote: true } }, models })).toBe('llama · Remote · Ollama');
    expect(externalProvider({ activeProvider: 'cli:codex' })).toBe(true);
    expect(externalProvider({ activeProvider: 'ollama', ollama: { remote: false } })).toBe(false);
    expect(externalProvider({ activeProvider: 'embedded' })).toBe(false);
    expect(externalProvider(null)).toBe(false);
  });

  it('asks for the embedded model download only when the embedded provider is active', () => {
    const models = { activeModelId: M15.id, models: [M3B, M15] };
    expect(needsModelDownload({ settings: { activeProvider: 'embedded' }, models })).toBe(true);
    expect(needsModelDownload({ settings: null, models })).toBe(true);
    expect(needsModelDownload({ settings: { activeProvider: 'ollama' }, models })).toBe(false);
    expect(needsModelDownload({ settings: { activeProvider: 'cli:codex' }, models })).toBe(false);
    expect(needsModelDownload({ settings: { activeProvider: 'openrouter' }, models })).toBe(false);
  });

  it('turns stored history (newest first) into a chronological conversation', () => {
    const history = [
      { id: 2, question: 'Second?', answerMd: 'B [b.js:1-2]', provider: 'embedded', model: M3B.id, createdAt: 20,
        citations: [{ ordinal: 1, path: 'b.js', startLine: 1, endLine: 2, isValid: true }] },
      { id: 1, question: 'First?', answerMd: 'A', provider: 'ollama', model: 'llama', createdAt: 10, citations: [] },
    ];
    const msgs = historyToMessages(history);
    expect(msgs.map((m) => m.kind)).toEqual(['user', 'ai', 'user', 'ai']);
    expect(msgs[0].text).toBe('First?');
    expect(msgs[2].text).toBe('Second?');
    expect(msgs[3]).toMatchObject({ text: 'B [b.js:1-2]', status: 'done', fromHistory: true });
    expect(msgs[3].citations).toHaveLength(1);
    expect(historyToMessages(null)).toEqual([]);
  });

  it('suggests follow-ups from the last answer, with a generic fallback', () => {
    const f = followUps({ citations: [{ path: 'src/auth/session.js', startLine: 1, endLine: 2, isValid: true }] });
    expect(f).toHaveLength(3);
    expect(f.some((q) => q.includes('session.js'))).toBe(true);
    expect(followUps(null)).toHaveLength(3);
  });

  it('pre-fills a question scoped to a file (FR-066)', () => {
    expect(fileQuestion('src/billing/invoice.ts')).toContain('src/billing/invoice.ts');
  });
});
