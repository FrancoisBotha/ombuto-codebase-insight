// AIEXP-004 (epic 12 FR-076, FR-081, NFR-021): the renderer model behind the
// Hotspots inspector's "Explain This Hotspot" AI block. Pure helpers plus a
// small explainer that runs idle → loading → result and keeps a per-path cache.
import { describe, it, expect, vi } from 'vitest';
import {
  EXPLAIN_STATUS, splitSuggestion, explanationMeta, explainFailureMessage, explainBlock,
  isExplainShortcut, createHotspotExplainer, aiProviderLabel,
} from '../../../src/renderer/lib/explainModel.js';

const SHA = 'abcdef1234567890'.padEnd(40, '0');
const AT = Math.floor(Date.UTC(2026, 10, 19, 9, 30) / 1000);
const expl = (over = {}) => ({
  kind: 'hotspot', target: 'src/a.js',
  bodyMd: 'a.js changes often and is complex.\n\n💡 Suggestion: Split the parser loop and add tests.',
  provider: 'ollama', model: 'llama3.1:8b', commitSha: SHA, createdAt: AT, guardLogId: null, cached: false, ...over,
});

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
};

describe('splitSuggestion', () => {
  it('separates the 💡 suggestion line from the explanation', () => {
    expect(splitSuggestion(expl().bodyMd)).toEqual({
      text: 'a.js changes often and is complex.',
      suggestion: 'Split the parser loop and add tests.',
    });
  });
  it('handles a 💡 line without the "Suggestion:" prefix, and no line at all', () => {
    expect(splitSuggestion('Body.\n💡 Add tests')).toEqual({ text: 'Body.', suggestion: 'Add tests' });
    expect(splitSuggestion('Only body.')).toEqual({ text: 'Only body.', suggestion: null });
    expect(splitSuggestion(null)).toEqual({ text: '', suggestion: null });
  });
});

describe('explanationMeta', () => {
  it('labels the result as AI with provider, model, short commit and date', () => {
    const m = explanationMeta(expl());
    expect(m.label).toBe('AI');
    expect(m.provider).toBe('Ollama');
    expect(m.model).toBe('llama3.1:8b');
    expect(m.commit).toBe('abcdef1');
    expect(m.date).toBe('2026-11-19');
    expect(m.line).toBe('AI · Ollama · llama3.1:8b · commit abcdef1 · 2026-11-19');
  });
  it('names the known providers', () => {
    expect(aiProviderLabel('embedded')).toBe('On-device');
    expect(aiProviderLabel('anthropic')).toBe('Anthropic');
    expect(aiProviderLabel('openrouter')).toBe('OpenRouter');
    expect(aiProviderLabel('other')).toBe('other');
  });
});

describe('explainFailureMessage', () => {
  it('gives guard block, cancel and provider errors their own inline message', () => {
    expect(explainFailureMessage({ code: 'guard_blocked', message: 'x' })).toMatch(/blocked by the outbound guard/i);
    expect(explainFailureMessage({ code: 'guard_failed_closed' })).toMatch(/guard/i);
    expect(explainFailureMessage({ code: 'cancelled' })).toMatch(/cancelled/i);
    expect(explainFailureMessage({ code: 'provider_failed', message: 'HTTP 500 from provider' })).toContain('HTTP 500 from provider');
    expect(explainFailureMessage({ code: 'no-bridge' })).toMatch(/not available/i);
    expect(explainFailureMessage({ code: 'weird', message: 'Something odd.' })).toBe('Something odd.');
    expect(explainFailureMessage(null)).toMatch(/could not/i);
  });
});

describe('explainBlock', () => {
  it('idle: a Generate action, never "Not analysed yet"', () => {
    const b = explainBlock({ status: EXPLAIN_STATUS.IDLE });
    expect(b.idle).toBe(true);
    expect(b.generateLabel).toBe('Generate');
    expect(JSON.stringify(b)).not.toMatch(/Not analysed yet/);
  });
  it('loading', () => {
    const b = explainBlock({ status: EXPLAIN_STATUS.LOADING });
    expect(b.loading).toBe(true);
    expect(b.idle).toBe(false);
    expect(b.done).toBe(false);
  });
  it('result: text, suggestion and meta', () => {
    const b = explainBlock({ status: EXPLAIN_STATUS.DONE, explanation: expl() });
    expect(b.done).toBe(true);
    expect(b.text).toBe('a.js changes often and is complex.');
    expect(b.suggestion).toBe('Split the parser loop and add tests.');
    expect(b.meta.line).toContain('commit abcdef1');
  });
  it('error: an inline message, keeping an earlier explanation visible', () => {
    const b = explainBlock({ status: EXPLAIN_STATUS.ERROR, explanation: expl(), error: { code: 'cancelled' } });
    expect(b.error).toMatch(/cancelled/i);
    expect(b.done).toBe(true);
    const e = explainBlock({ status: EXPLAIN_STATUS.ERROR, error: { code: 'guard_blocked' } });
    expect(e.done).toBe(false);
    expect(e.idle).toBe(true);
    expect(e.error).toMatch(/guard/i);
  });
});

describe('isExplainShortcut', () => {
  it('matches ⌘E and Ctrl+E only', () => {
    expect(isExplainShortcut({ key: 'e', metaKey: true })).toBe(true);
    expect(isExplainShortcut({ key: 'E', ctrlKey: true })).toBe(true);
    expect(isExplainShortcut({ key: 'e' })).toBe(false);
    expect(isExplainShortcut({ key: 'E', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(isExplainShortcut({ key: 'e', ctrlKey: true, altKey: true })).toBe(false);
    expect(isExplainShortcut({ key: 'j', ctrlKey: true })).toBe(false);
  });
});

describe('createHotspotExplainer', () => {
  const make = (over = {}) => {
    const states = [];
    const deps = {
      fetchCached: vi.fn(async () => ({ ok: true, explanation: null })),
      generate: vi.fn(async (p) => ({ ok: true, explanation: expl({ target: p }) })),
      regenerate: vi.fn(async (p) => ({ ok: true, explanation: expl({ target: p, bodyMd: 'New.\n💡 Suggestion: New tip.' }) })),
      ...over,
    };
    const ex = createHotspotExplainer({ ...deps, onChange: (s) => states.push(s) });
    return { ex, deps, states };
  };

  it('idle → loading → result', async () => {
    const { ex, deps, states } = make();
    await ex.select('src/a.js');
    expect(ex.state.status).toBe('idle');
    const run = ex.explain();
    expect(ex.state.status).toBe('loading');
    await run;
    expect(deps.generate).toHaveBeenCalledWith('src/a.js');
    expect(ex.state.status).toBe('done');
    expect(ex.state.explanation.target).toBe('src/a.js');
    expect(states.map((s) => s.status)).toEqual(expect.arrayContaining(['idle', 'loading', 'done']));
  });

  it('shows a stored explanation on select without an AI request', async () => {
    const { ex, deps } = make({ fetchCached: vi.fn(async (p) => ({ ok: true, explanation: expl({ target: p, cached: true }) })) });
    await ex.select('src/a.js');
    expect(ex.state.status).toBe('done');
    expect(deps.generate).not.toHaveBeenCalled();
  });

  it('shows a cached explanation immediately on reselect', async () => {
    const d = deferred();
    const fetchCached = vi.fn(async () => ({ ok: true, explanation: null }));
    const { ex } = make({ fetchCached });
    await ex.select('src/a.js');
    await ex.explain();
    await ex.select('src/b.js');
    expect(ex.state.status).toBe('idle');
    fetchCached.mockImplementation(() => d.promise);
    ex.select('src/a.js');
    // Synchronously, before the cache read answers.
    expect(ex.state.status).toBe('done');
    expect(ex.state.explanation.target).toBe('src/a.js');
    d.resolve({ ok: true, explanation: expl({ cached: true }) });
  });

  it('Regenerate replaces the cached explanation', async () => {
    const { ex, deps } = make();
    await ex.select('src/a.js');
    await ex.explain();
    await ex.regenerate();
    expect(deps.regenerate).toHaveBeenCalledWith('src/a.js');
    expect(ex.state.explanation.bodyMd).toMatch(/^New\./);
    await ex.select('src/b.js');
    ex.select('src/a.js');
    expect(ex.state.explanation.bodyMd).toMatch(/^New\./);
  });

  it('a failure is an inline error; a failed regenerate keeps the old explanation', async () => {
    const { ex } = make({
      generate: vi.fn(async () => ({ ok: false, code: 'guard_blocked', message: 'Blocked.' })),
    });
    await ex.select('src/a.js');
    await ex.explain();
    expect(ex.state.status).toBe('error');
    expect(ex.state.error.code).toBe('guard_blocked');
    expect(ex.state.explanation).toBeNull();

    const r = make({ regenerate: vi.fn(async () => ({ ok: false, code: 'provider_failed', message: 'HTTP 500' })) });
    await r.ex.select('src/a.js');
    await r.ex.explain();
    await r.ex.regenerate();
    expect(r.ex.state.status).toBe('error');
    expect(r.ex.state.explanation.target).toBe('src/a.js');
  });

  it('a thrown generate becomes an inline error', async () => {
    const { ex } = make({ generate: vi.fn(async () => { throw new Error('boom'); }) });
    await ex.select('src/a.js');
    await ex.explain();
    expect(ex.state.status).toBe('error');
  });

  it('drops a result that arrives after the selection moved on', async () => {
    const d = deferred();
    const { ex } = make({ generate: vi.fn(() => d.promise) });
    await ex.select('src/a.js');
    const run = ex.explain();
    await ex.select('src/b.js');
    d.resolve({ ok: true, explanation: expl() });
    await run;
    expect(ex.state.path).toBe('src/b.js');
    expect(ex.state.status).toBe('idle');
    // ... but it is cached for a.js.
    ex.select('src/a.js');
    expect(ex.state.status).toBe('done');
  });

  it('ignores explain while loading or with no selection', async () => {
    const { ex, deps } = make();
    await ex.explain();
    expect(deps.generate).not.toHaveBeenCalled();
    await ex.select('src/a.js');
    const run = ex.explain();
    ex.explain();
    await run;
    expect(deps.generate).toHaveBeenCalledTimes(1);
  });
});
