// AIEXP-005 (epic 12 FR-077, FR-078, FR-081): the renderer model behind the
// commit "What changed" and Overview Recent Activity AI blocks: the idle →
// loading → result states, cached loads without a new request, Regenerate,
// the provider · model · commit · date label, file chips and inline errors.
import { describe, it, expect, vi } from 'vitest';
import {
  AI_PHASE, aiMeta, aiErrorView, fileChips, aiBlockView, createExplanationController,
} from '../../../src/renderer/lib/aiExplanationModel.js';

const SHA = 'abc1234'.padEnd(40, '0');
const AT = 1_760_000_000; // 2025-10-09 08:53 UTC

const explanation = (over = {}) => ({
  kind: 'commit', target: 'c0ffee', bodyMd: 'Adds **retry** to `invoice.ts`.', provider: 'openrouter', model: 'gpt-x',
  commitSha: SHA, createdAt: AT, guardLogId: 7, cached: true, ...over,
});

/** A promise with its resolver, to observe the loading phase. */
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

describe('aiMeta', () => {
  it('labels provider, model, commit and date', () => {
    const m = aiMeta(explanation());
    expect(m.provider).toBe('openrouter');
    expect(m.model).toBe('gpt-x');
    expect(m.commit).toBe('abc1234');
    expect(m.date).toContain('2025');
    expect(m.text).toBe(`openrouter · gpt-x · commit abc1234 · ${m.date}`);
  });

  it('is null without an explanation and dashes missing fields', () => {
    expect(aiMeta(null)).toBeNull();
    const m = aiMeta(explanation({ provider: '', model: null, commitSha: null, createdAt: null }));
    expect(m.text).toBe('— · — · commit — · —');
  });
});

describe('aiErrorView', () => {
  it('maps a guard block, a cancel and a provider failure to inline errors', () => {
    const blocked = aiErrorView({ ok: false, code: 'guard_blocked', message: 'A secret was found.' });
    expect(blocked.kind).toBe('blocked');
    expect(blocked.title).toMatch(/guard/i);
    expect(blocked.message).toBe('A secret was found.');
    expect(aiErrorView({ ok: false, code: 'guard_failed_closed', message: 'x' }).kind).toBe('blocked');

    const cancelled = aiErrorView({ ok: false, code: 'cancelled', message: 'Cancelled. Nothing was sent.' });
    expect(cancelled.kind).toBe('cancelled');
    expect(cancelled.title).toMatch(/cancel/i);

    const failed = aiErrorView({ ok: false, code: 'provider_failed', message: 'HTTP 500' });
    expect(failed.kind).toBe('failed');
    expect(failed.message).toBe('HTTP 500');
  });

  it('explains a missing bridge and fills in a missing message', () => {
    expect(aiErrorView({ ok: false, code: 'no-bridge', message: '' }).message).toMatch(/not available/i);
    expect(aiErrorView({ ok: false, code: 'empty_answer' }).message.length).toBeGreaterThan(0);
    expect(aiErrorView(null)).toBeNull();
  });
});

describe('fileChips', () => {
  it('splits the named paths into name and directory, without duplicates', () => {
    expect(fileChips(explanation({ files: ['src/billing/invoice.ts', 'README.md', 'README.md', 7] }))).toEqual([
      { path: 'src/billing/invoice.ts', name: 'invoice.ts', dir: 'src/billing' },
      { path: 'README.md', name: 'README.md', dir: '' },
    ]);
    expect(fileChips(explanation())).toEqual([]);
    expect(fileChips(null)).toEqual([]);
  });
});

describe('aiBlockView', () => {
  it('offers Generate when idle and Regenerate with a result', () => {
    const idle = aiBlockView({ phase: AI_PHASE.IDLE, target: 'x', explanation: null, error: null });
    expect(idle.phase).toBe('idle');
    expect(idle.action).toBe('Generate');
    expect(idle.canGenerate).toBe(true);
    expect(idle.meta).toBeNull();

    const done = aiBlockView({ phase: AI_PHASE.RESULT, target: 'x', explanation: explanation({ files: ['a/b.js'] }), error: null });
    expect(done.phase).toBe('result');
    expect(done.action).toBe('Regenerate');
    expect(done.body).toContain('retry');
    expect(done.meta.commit).toBe('abc1234');
    expect(done.files).toHaveLength(1);
    expect(done.label).toBe('AI');
  });

  it('cannot generate while loading or without a target', () => {
    expect(aiBlockView({ phase: AI_PHASE.LOADING, target: 'x' }).canGenerate).toBe(false);
    expect(aiBlockView({ phase: AI_PHASE.IDLE, target: null }).canGenerate).toBe(false);
  });

  it('shows the error with a retry action, keeping any earlier result', () => {
    const v = aiBlockView({ phase: AI_PHASE.ERROR, target: 'x', explanation: explanation(), error: { ok: false, code: 'cancelled', message: 'Cancelled.' } });
    expect(v.error.kind).toBe('cancelled');
    expect(v.action).toBe('Regenerate');
    expect(v.body).toContain('retry');
    const none = aiBlockView({ phase: AI_PHASE.ERROR, target: 'x', explanation: null, error: { ok: false, code: 'provider_failed', message: 'no' } });
    expect(none.action).toBe('Try again');
  });
});

describe('createExplanationController', () => {
  const make = (over = {}) => {
    const api = {
      fetch: vi.fn(async () => ({ ok: true, explanation: null })),
      generate: vi.fn(async () => ({ ok: true, explanation: explanation({ cached: false }) })),
      regenerate: vi.fn(async () => ({ ok: true, explanation: explanation({ cached: false, bodyMd: 'New text' }) })),
      ...over,
    };
    return { api, c: createExplanationController({ kind: 'commit', ...api }) };
  };

  it('loads a cached result without a new request', async () => {
    const { api, c } = make({ fetch: vi.fn(async () => ({ ok: true, explanation: explanation() })) });
    await c.load('c0ffee');
    expect(api.fetch).toHaveBeenCalledWith('commit', 'c0ffee');
    expect(api.generate).not.toHaveBeenCalled();
    expect(api.regenerate).not.toHaveBeenCalled();
    expect(c.state.phase).toBe('result');
    expect(c.view().meta.provider).toBe('openrouter');
  });

  it('stays idle with nothing cached, then goes idle → loading → result on Generate', async () => {
    const d = deferred();
    const { api, c } = make({ generate: vi.fn(() => d.promise) });
    await c.load('c0ffee');
    expect(c.state.phase).toBe('idle');
    const run = c.run();
    expect(c.state.phase).toBe('loading');
    d.resolve({ ok: true, explanation: explanation({ cached: false }) });
    await run;
    expect(api.generate).toHaveBeenCalledWith('commit', 'c0ffee');
    expect(c.state.phase).toBe('result');
  });

  it('Regenerate asks for a new one and replaces the result', async () => {
    const { api, c } = make({ fetch: vi.fn(async () => ({ ok: true, explanation: explanation() })) });
    await c.load('c0ffee');
    await c.run();
    expect(api.regenerate).toHaveBeenCalledWith('commit', 'c0ffee');
    expect(api.generate).not.toHaveBeenCalled();
    expect(c.view().body).toBe('New text');
  });

  it('shows guard blocks, cancels and provider failures as errors', async () => {
    for (const code of ['guard_blocked', 'cancelled', 'provider_failed']) {
      const { c } = make({ generate: vi.fn(async () => ({ ok: false, code, message: `m-${code}` })) });
      await c.load('c0ffee');
      await c.run();
      expect(c.state.phase).toBe('error');
      expect(c.view().error.message).toBe(`m-${code}`);
    }
  });

  it('treats a rejected call as a failure', async () => {
    const { c } = make({ generate: vi.fn(async () => { throw new Error('boom'); }) });
    await c.load('c0ffee');
    await c.run();
    expect(c.state.phase).toBe('error');
    expect(c.view().error.message).toBe('boom');
  });

  it('ignores a stale answer after the target changes', async () => {
    const d = deferred();
    const { c } = make({ generate: vi.fn(() => d.promise) });
    await c.load('one');
    const run = c.run();
    await c.load('two');
    d.resolve({ ok: true, explanation: explanation({ target: 'one' }) });
    await run;
    expect(c.state.target).toBe('two');
    expect(c.state.phase).toBe('idle');
    expect(c.state.explanation).toBeNull();
  });

  it('does nothing without a target', async () => {
    const { api, c } = make();
    await c.load(null);
    await c.run();
    expect(api.fetch).not.toHaveBeenCalled();
    expect(api.generate).not.toHaveBeenCalled();
    expect(c.view().canGenerate).toBe(false);
  });
});
