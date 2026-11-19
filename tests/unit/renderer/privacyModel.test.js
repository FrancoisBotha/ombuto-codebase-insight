// GUARD-007 (epic 11 FR-075): the privacy badge shows the active mode —
// Local · Embedded, Local · Ollama, OpenRouter, Direct API, and a remote
// Ollama distinctly — and Settings' "Sent per request" / "Never sent" panels
// describe what really happens in that mode.
import { describe, it, expect } from 'vitest';
import {
  PRIVACY_MODES, privacyBadge, privacyModeFromState, privacyPanels,
} from '../../../src/renderer/lib/privacyModel.js';

const mode = (m, over = {}) => ({ mode: m, label: '', remote: false, provider: '', model: null, ...over });

describe('privacy badge (GUARD-007)', () => {
  it('labels every mode, remote Ollama distinctly', () => {
    expect(privacyBadge(mode('local_embedded')).label).toBe('Local · Embedded');
    expect(privacyBadge(mode('local_ollama')).label).toBe('Local · Ollama');
    expect(privacyBadge(mode('openrouter', { remote: true })).label).toBe('OpenRouter');
    expect(privacyBadge(mode('direct', { remote: true, provider: 'anthropic' })).label).toBe('Direct API');
    const remoteOllama = privacyBadge(mode('remote_ollama', { remote: true }));
    expect(remoteOllama.label).toBe('Remote · Ollama');
    expect(remoteOllama.label).not.toBe(privacyBadge(mode('local_ollama')).label);
    expect(Object.values(PRIVACY_MODES).sort()).toEqual(['direct', 'local_cli', 'local_embedded', 'local_ollama', 'openrouter', 'remote_ollama']);
  });

  it('marks remote modes as remote with a different icon and tooltip', () => {
    const local = privacyBadge(mode('local_embedded'));
    const remote = privacyBadge(mode('openrouter', { remote: true }));
    expect(local.remote).toBe(false);
    expect(remote.remote).toBe(true);
    expect(local.icon).not.toBe(remote.icon);
    expect(local.title).toMatch(/this machine/i);
    expect(remote.title).toMatch(/guard/i);
  });

  it('defaults to Local · Embedded for nothing or an unknown mode', () => {
    expect(privacyBadge(null).label).toBe('Local · Embedded');
    expect(privacyBadge(mode('bogus')).label).toBe('Local · Embedded');
  });
});

describe('privacyModeFromState (GUARD-007)', () => {
  it("prefers main's privacy mode", () => {
    expect(privacyModeFromState({ llm: 'local', localProvider: 'embedded', privacyMode: mode('openrouter', { remote: true }) }).mode).toBe('openrouter');
  });

  it('derives the mode from the store before main has answered', () => {
    expect(privacyModeFromState({ llm: 'local', localProvider: 'ollama' }).mode).toBe('local_ollama');
    expect(privacyModeFromState({ llm: 'local', localProvider: 'embedded' }).mode).toBe('local_embedded');
    expect(privacyModeFromState({ llm: 'openrouter' }).mode).toBe('openrouter');
    expect(privacyModeFromState({ llm: 'cloud' }).mode).toBe('direct');
    expect(privacyModeFromState({}).mode).toBe('local_embedded');
  });

  it('ignores a malformed privacy mode from main', () => {
    expect(privacyModeFromState({ llm: 'local', localProvider: 'ollama', privacyMode: { mode: 'nope' } }).mode).toBe('local_ollama');
  });
});

describe('"Sent per request" / "Never sent" panels (GUARD-007)', () => {
  it('local modes: question and snippets stay on this machine', () => {
    const p = privacyPanels(mode('local_embedded'));
    expect(p.sent.join(' ')).toMatch(/question/i);
    expect(p.sent.join(' ')).toMatch(/snippet/i);
    expect(p.dest).toMatch(/embedded model/i);
    expect(p.dest).toMatch(/never leaves this machine/i);
    expect(p.never.join(' ')).toMatch(/network/i);
    expect(p.sent.join(' ')).not.toMatch(/guard/i);

    const o = privacyPanels(mode('local_ollama'));
    expect(o.dest).toMatch(/Ollama server on this machine/i);
  });

  it('OpenRouter: question + retrieved snippets after the guard; never keys, full repo, git history', () => {
    const p = privacyPanels(mode('openrouter', { remote: true, model: 'anthropic/claude-sonnet' }));
    const sent = p.sent.join(' ');
    expect(sent).toMatch(/question/i);
    expect(sent).toMatch(/retrieved snippets/i);
    expect(sent).toMatch(/after the outbound guard/i);
    expect(p.dest).toMatch(/openrouter\.ai/);
    expect(p.dest).toMatch(/anthropic\/claude-sonnet/);
    const never = p.never.join(' ');
    expect(never).toMatch(/API key/i);
    expect(never).toMatch(/full repository/i);
    expect(never).toMatch(/git history/i);
  });

  it('Direct API names the provider endpoint and the approval step when it is on', () => {
    const a = privacyPanels(mode('direct', { remote: true, provider: 'anthropic', model: 'claude-x' }));
    expect(a.dest).toMatch(/api\.anthropic\.com/);
    const o = privacyPanels(mode('direct', { remote: true, provider: 'openai', model: 'gpt-x' }), { askBeforeEachRequest: true });
    expect(o.dest).toMatch(/api\.openai\.com/);
    expect(o.sent.join(' ')).toMatch(/only after you approve/i);
    expect(a.sent.join(' ')).not.toMatch(/only after you approve/i);
  });

  it('remote Ollama is treated as remote and goes through the guard', () => {
    const p = privacyPanels(mode('remote_ollama', { remote: true, provider: 'ollama', model: 'llama3' }), { endpoint: 'http://gpu-box:11434' });
    expect(p.sent.join(' ')).toMatch(/after the outbound guard/i);
    expect(p.dest).toMatch(/gpu-box:11434/);
    expect(p.dest).not.toMatch(/never leaves this machine/i);
    expect(p.never.join(' ')).toMatch(/git history/i);
  });
});
