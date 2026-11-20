// HELP-011 (epic 21 FR-149): the title-bar provider indicator's model —
// method · provider · model labels, long model names truncated, the readiness
// dot colour, and the details tooltip (where data goes, the Ollama endpoint,
// OpenRouter routing / data collection, the guard state).
import { describe, it, expect } from 'vitest';
import {
  MODEL_DISPLAY_MAX,
  READINESS_COLORS,
  providerIndicator,
  truncateModel,
} from '../../../src/renderer/lib/providerIndicatorModel.js';

const EMBEDDED = { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'Qwen2.5-Coder 3B', readiness: 'ready' };
const OLLAMA = { mode: 'local_ollama', label: 'Local · Ollama', remote: false, provider: 'ollama', model: 'llama3.1:8b', readiness: 'ready' };
const REMOTE_OLLAMA = { mode: 'remote_ollama', label: 'Remote · Ollama', remote: true, provider: 'ollama', model: 'llama3.1:8b', readiness: 'ready' };
const OPENROUTER = { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: null, model: 'anthropic/claude-sonnet', readiness: 'ready' };
const DIRECT = { mode: 'direct', label: 'Direct API', remote: true, provider: 'anthropic', model: 'claude-sonnet', readiness: 'ready' };
const CLI = { mode: 'local_cli', label: 'Local CLI · Claude Code', remote: true, provider: 'cli:claude', model: 'Claude Code', bypass: false, readiness: 'ready' };

const detail = (ind, key) => ind.details.find((d) => d.key === key);

describe('providerIndicator labels (HELP-011)', () => {
  it.each([
    [EMBEDDED, 'Local · Embedded · Qwen2.5-Coder 3B'],
    [OLLAMA, 'Local · Ollama · llama3.1:8b'],
    [REMOTE_OLLAMA, 'Remote · Ollama · llama3.1:8b'],
    [OPENROUTER, 'OpenRouter · anthropic/claude-sonnet'],
    [DIRECT, 'Direct API · Anthropic · claude-sonnet'],
    [{ ...DIRECT, provider: 'openai', model: 'gpt-4o' }, 'Direct API · OpenAI · gpt-4o'],
    [CLI, 'Local CLI · Claude Code'],
    [{ ...CLI, label: 'Local CLI · Codex', provider: 'cli:codex', model: 'Codex' }, 'Local CLI · Codex'],
  ])('%o → %s', (mode, label) => {
    expect(providerIndicator(mode).label).toBe(label);
  });

  it('leaves the model part out when no model is chosen', () => {
    const ind = providerIndicator({ ...OPENROUTER, model: null, readiness: 'not_configured' });
    expect(ind.label).toBe('OpenRouter');
    expect(ind.prefix).toBe('OpenRouter');
    expect(ind.modelText).toBe('');
  });

  it('shows the method alone for a Direct API mode with no provider (before main answers)', () => {
    expect(providerIndicator({ mode: 'direct', label: 'Direct API', remote: true, provider: null, model: null }).label).toBe('Direct API');
  });

  it('truncates a long model name and keeps the full name in the tooltip', () => {
    const long = 'meta-llama/llama-3.1-405b-instruct-turbo-preview';
    const ind = providerIndicator({ ...OPENROUTER, model: long });
    expect(ind.truncated).toBe(true);
    expect(ind.modelText.length).toBeLessThanOrEqual(MODEL_DISPLAY_MAX);
    expect(ind.modelText.endsWith('…')).toBe(true);
    expect(ind.label).toBe(`OpenRouter · ${long}`);
    expect(detail(ind, 'model').value).toBe(long);
  });

  it('truncateModel keeps short names as they are', () => {
    expect(truncateModel('qwen')).toEqual({ text: 'qwen', truncated: false });
    expect(truncateModel('')).toEqual({ text: '', truncated: false });
    expect(truncateModel('abcdefghij', 5)).toEqual({ text: 'abcd…', truncated: true });
  });
});

describe('providerIndicator readiness dot (HELP-011)', () => {
  it.each([
    ['ready', 'var(--om-mint)'],
    ['downloading', 'var(--om-blue)'],
    ['not_configured', 'var(--om-tone-yellow-fg)'],
    ['model_missing', 'var(--om-tone-yellow-fg)'],
    ['unreachable', 'var(--om-danger)'],
  ])('%s → %s', (readiness, color) => {
    const ind = providerIndicator({ ...EMBEDDED, readiness });
    expect(ind.readiness).toBe(readiness);
    expect(ind.dotColor).toBe(color);
    expect(READINESS_COLORS[readiness]).toBe(color);
    expect(ind.readinessLabel).not.toBe('');
  });

  it('reports unknown readiness (muted dot) when main has not said', () => {
    const ind = providerIndicator({ mode: 'local_embedded', label: 'Local · Embedded', remote: false });
    expect(ind.readiness).toBe('unknown');
    expect(ind.dotColor).not.toBe(READINESS_COLORS.ready);
  });

  it('names the embedded model as not downloaded', () => {
    expect(providerIndicator({ ...EMBEDDED, readiness: 'model_missing' }).readinessLabel).toMatch(/not downloaded/i);
  });
});

describe('providerIndicator details tooltip (HELP-011)', () => {
  it('embedded: data stays on this machine, guard not needed', () => {
    const ind = providerIndicator(EMBEDDED);
    expect(detail(ind, 'destination').value).toMatch(/never leaves this machine/);
    expect(ind.guard.state).toBe('local');
    expect(detail(ind, 'guard').value).toMatch(/not needed/i);
    expect(detail(ind, 'endpoint')).toBeUndefined();
  });

  it('Ollama: shows the endpoint from the provider settings', () => {
    const ind = providerIndicator(OLLAMA, { settings: { ollama: { endpoint: 'http://127.0.0.1:11434', model: 'llama3.1:8b' } } });
    expect(detail(ind, 'endpoint').value).toBe('http://127.0.0.1:11434');
    expect(detail(ind, 'destination').value).toMatch(/Ollama server on this machine/);
  });

  it('remote Ollama: endpoint, guarded', () => {
    const ind = providerIndicator(REMOTE_OLLAMA, { settings: { ollama: { endpoint: 'https://gpu.example.com:11434' } } });
    expect(detail(ind, 'endpoint').value).toBe('https://gpu.example.com:11434');
    expect(detail(ind, 'destination').value).toMatch(/gpu\.example\.com/);
    expect(ind.guard.state).toBe('guarded');
    expect(detail(ind, 'guard').value).toMatch(/outbound guard/);
  });

  it('OpenRouter: routing and data collection from the settings', () => {
    const settings = { openRouter: { model: 'anthropic/claude-sonnet', routing: { sort: 'price', allowFallbacks: true, dataCollection: 'deny' }, allowedProviders: [] } };
    const ind = providerIndicator(OPENROUTER, { settings });
    expect(detail(ind, 'destination').value).toMatch(/openrouter\.ai/);
    expect(detail(ind, 'routing').value).toMatch(/OpenRouter picks the provider/);
    expect(detail(ind, 'routing').value).toMatch(/price/);
    expect(detail(ind, 'dataCollection').value).toMatch(/^Denied/);
    expect(ind.guard.state).toBe('guarded');
  });

  it('OpenRouter: a pinned provider and data collection allowed', () => {
    const settings = { openRouter: { routing: { sort: '', allowFallbacks: false, dataCollection: 'allow' }, allowedProviders: ['Anthropic'] } };
    const ind = providerIndicator({ ...OPENROUTER, provider: 'Anthropic' }, { settings });
    expect(detail(ind, 'routing').value).toMatch(/Pinned to Anthropic/);
    expect(detail(ind, 'routing').value).toMatch(/no fallbacks/);
    expect(detail(ind, 'dataCollection').value).toMatch(/^Allowed/);
  });

  it('OpenRouter without settings still shows the routing provider from the payload', () => {
    const ind = providerIndicator({ ...OPENROUTER, provider: 'Anthropic' });
    expect(detail(ind, 'routing').value).toMatch(/Pinned to Anthropic/);
  });

  it('Direct API: the provider host', () => {
    expect(detail(providerIndicator(DIRECT), 'destination').value).toMatch(/api\.anthropic\.com/);
    expect(detail(providerIndicator({ ...DIRECT, provider: 'openai' }), 'destination').value).toMatch(/api\.openai\.com/);
  });

  it('Local CLI: guarded, then "Guard bypassed" with bypass on', () => {
    expect(providerIndicator(CLI).guard.state).toBe('guarded');
    const ind = providerIndicator({ ...CLI, bypass: true });
    expect(ind.guard.state).toBe('guard_bypassed');
    expect(ind.guard.label).toBe('Guard bypassed');
    expect(detail(ind, 'guard').value).toMatch(/^Guard bypassed/);
    expect(detail(ind, 'destination').value).toMatch(/bypassed/);
  });

  it('every tooltip has a status line', () => {
    for (const m of [EMBEDDED, OLLAMA, REMOTE_OLLAMA, OPENROUTER, DIRECT, CLI]) {
      expect(detail(providerIndicator(m), 'status').value).not.toBe('');
    }
  });
});
