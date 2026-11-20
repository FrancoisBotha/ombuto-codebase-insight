// HELP-007: the help:context IPC handler. It takes the renderer's small plain
// descriptor, builds the screen context in main for the open repo's commit and
// never touches a provider (NFR-042: opening the panel sends nothing).
import { describe, it, expect, vi } from 'vitest';
import { createHelpHandlers } from '../../../../src/main/help/helpIpc.js';
import { emptyScreenContext } from '../../../../src/main/help/screenContext.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';

describe('help:context IPC (HELP-007)', () => {
  it('defines the help:context channel', () => {
    expect(IPC.HELP_CONTEXT).toBe('help:context');
  });

  it('builds the context for the open repo at its HEAD with the saved thresholds', () => {
    const db = { name: 'db' };
    const build = vi.fn(() => ({ screen: 'complexity', text: 'x', facts: {}, truncated: false }));
    const h = createHelpHandlers({
      query: (fn) => fn(db, { headSha: 'abc' }),
      thresholds: () => '15/30',
      build,
    });
    const r = h.context({ screen: 'complexity', tab: 'functions' });
    expect(r).toEqual({ screen: 'complexity', text: 'x', facts: {}, truncated: false });
    expect(build).toHaveBeenCalledWith(db, { screen: 'complexity', selection: null, tab: 'functions', filters: {} }, {
      commitSha: 'abc',
      thresholds: { warn: 15, critical: 30 },
    });
  });

  it('answers an empty context with no repo open, for a bad descriptor, or when the build throws', () => {
    const none = createHelpHandlers({ query: () => null, build: vi.fn() });
    expect(none.context({ screen: 'overview' })).toEqual(emptyScreenContext('overview'));
    const h = createHelpHandlers({ query: (fn) => fn({}, { headSha: 'abc' }), build: vi.fn() });
    expect(h.context(42)).toEqual(emptyScreenContext(null));
    const throws = createHelpHandlers({
      query: (fn) => fn({}, { headSha: 'abc' }),
      build: () => {
        throw new Error('boom');
      },
    });
    expect(throws.context({ screen: 'overview' })).toEqual(emptyScreenContext('overview'));
  });

  it('uses the real builders by default (Welcome is empty without touching the database)', () => {
    const h = createHelpHandlers({ query: (fn) => fn({}, { headSha: 'abc' }) });
    expect(h.context({ screen: 'welcome' })).toEqual(emptyScreenContext('welcome'));
  });
});
