// LCLI-007 (epic 13 FR-084): the privacy badge modes for a local CLI. An
// active CLI shows "Local CLI · <name>"; while "Let the CLI read the repo
// directly" is on, the badge is in a yellow "Guard bypassed" state.
import { describe, it, expect } from 'vitest';
import { privacyBadge, GUARD_BYPASSED_LABEL } from '../../../src/renderer/lib/privacyModel.js';

const cli = (over = {}) => ({ mode: 'local_cli', label: 'Local CLI · Claude Code', remote: true, provider: 'cli:claude', model: 'Claude Code', bypass: false, ...over });

describe('privacyBadge: Local CLI modes (LCLI-007)', () => {
  it('shows "Local CLI · <name>" for an active CLI provider, guarded', () => {
    const b = privacyBadge(cli());
    expect(b.label).toBe('Local CLI · Claude Code');
    expect(b.bypassed).toBe(false);
    expect(b.state).toBe('guarded');
    expect(b.stateLabel).toBe('');
  });

  it('names each CLI from main', () => {
    expect(privacyBadge(cli({ label: 'Local CLI · Codex', provider: 'cli:codex', model: 'Codex' })).label).toBe('Local CLI · Codex');
    expect(privacyBadge(cli({ label: 'Local CLI · Gemini CLI', provider: 'cli:gemini' })).label).toBe('Local CLI · Gemini CLI');
  });

  it('is a yellow "Guard bypassed" state while bypass is on', () => {
    const b = privacyBadge(cli({ bypass: true }));
    expect(GUARD_BYPASSED_LABEL).toBe('Guard bypassed');
    expect(b.label).toBe('Local CLI · Claude Code');
    expect(b.bypassed).toBe(true);
    expect(b.state).toBe('guard_bypassed');
    expect(b.stateLabel).toBe('Guard bypassed');
    expect(b.color).toBe('var(--om-tone-yellow-fg)');
    expect(b.icon).toBe('shield-off-outline');
    expect(b.title).toMatch(/bypass/i);
  });

  it('ignores a bypass flag outside the local CLI mode', () => {
    const b = privacyBadge({ mode: 'openrouter', label: 'OpenRouter', remote: true, bypass: true });
    expect(b.bypassed).toBe(false);
    expect(b.state).toBe('guarded');
    expect(b.icon).toBe('shield-sync-outline');
  });

  it('keeps the local modes local', () => {
    const b = privacyBadge({ mode: 'local_embedded' });
    expect(b).toMatchObject({ label: 'Local · Embedded', remote: false, bypassed: false, state: 'local' });
  });
});
