// CMAP-004 (epic 26 FR-161, FR-162, FR-163, FR-166): the pure Code Map screen
// model: the run scale label, the warnings dialog rows, the working tree
// warning, the CLI picker default, elapsed time and the screen state.
import { describe, it, expect } from 'vitest';
import {
  scaleLabel,
  sizeText,
  warningRows,
  worktreeWarning,
  defaultCliId,
  formatElapsed,
  timeoutText,
  isRunActive,
  isRunFailed,
  staleModuleCount,
} from '../../../src/renderer/lib/codemapModel.js';

const SHA = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);

describe('codemapModel: scale and size', () => {
  it('labels small, medium and large runs from the file count', () => {
    expect(scaleLabel(40)).toBe('a small run');
    expect(scaleLabel(400)).toBe('a medium run');
    expect(scaleLabel(1240)).toBe('a large run');
  });

  it('writes the size as "≈ N files: a <scale> run" with the LOC', () => {
    const t = sizeText({ files: 1240, loc: 98765 });
    expect(t).toContain('≈ 1,240 files: a large run');
    expect(t).toContain('98,765 lines of code');
  });
});

describe('codemapModel: warnings dialog rows', () => {
  const pre = { size: { files: 1240, loc: 98765 }, stale: { changed: ['src/a'], added: ['src/b'], removed: [] } };

  it('has the three rows (reads the codebase, uses a lot of context, takes a long time) with their icons', () => {
    const rows = warningRows(pre, 'full');
    expect(rows.map((r) => r.key)).toEqual(['read', 'context', 'time']);
    expect(rows.map((r) => r.icon)).toEqual(['mdi-folder-eye-outline', 'mdi-gauge-full', 'mdi-timer-sand']);
    expect(rows[0].text).toMatch(/reads files in the repository directly/i);
    expect(rows[0].text).toMatch(/outbound guard does not check/i);
    expect(rows[0].bypass).toBe(true);
    expect(rows[1].text).toContain('≈ 1,240 files: a large run');
    expect(rows[2].text).toMatch(/5 to 30 minutes/);
    expect(rows[2].text).toMatch(/cancel/i);
  });

  it('says an update run reads only the changed modules', () => {
    const rows = warningRows(pre, 'update');
    expect(rows[1].text).toMatch(/reads only the changed modules/i);
    expect(rows[1].text).toContain('2 modules');
  });
});

describe('codemapModel: working tree warning', () => {
  it('is null when HEAD is the analysed commit and the tree is clean', () => {
    expect(worktreeWarning({ analysed: SHA, head: SHA, differs: false, dirty: false })).toBeNull();
  });

  it('warns when HEAD differs from the analysed commit', () => {
    const w = worktreeWarning({ analysed: SHA, head: HEAD, differs: true, dirty: false });
    expect(w).toMatch(/bbbbbbb/);
    expect(w).toMatch(/aaaaaaa/);
    expect(w).toMatch(/re-analys/i);
  });

  it('warns when the working tree has uncommitted changes', () => {
    expect(worktreeWarning({ analysed: SHA, head: SHA, differs: false, dirty: true })).toMatch(/uncommitted changes/i);
  });
});

describe('codemapModel: CLI picker, timing and run state', () => {
  const clis = [{ id: 'cli:claude', displayName: 'Claude Code' }, { id: 'cli:gemini', displayName: 'Gemini CLI' }];

  it('defaults to the active provider when supported, otherwise the first installed one', () => {
    expect(defaultCliId(clis, 'cli:gemini')).toBe('cli:gemini');
    expect(defaultCliId(clis, 'cli:codex')).toBe('cli:claude');
    expect(defaultCliId([], 'cli:claude')).toBeNull();
  });

  it('formats elapsed time and the timeout', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(65_000)).toBe('1:05');
    expect(formatElapsed(3_725_000)).toBe('1:02:05');
    expect(timeoutText(30 * 60_000)).toBe('30 minutes');
  });

  it('knows active and failed runs', () => {
    expect(isRunActive({ state: 'running' })).toBe(true);
    expect(isRunActive({ state: 'validating' })).toBe(true);
    expect(isRunActive({ state: 'done' })).toBe(false);
    expect(isRunActive(null)).toBe(false);
    expect(isRunFailed({ state: 'failed' })).toBe(true);
    expect(isRunFailed({ state: 'timeout' })).toBe(true);
    expect(isRunFailed({ state: 'cancelled' })).toBe(false);
  });

  it('counts the stale modules', () => {
    expect(staleModuleCount({ changed: ['a'], added: ['b', 'c'], removed: ['d'] })).toBe(4);
    expect(staleModuleCount(null)).toBe(0);
  });
});
