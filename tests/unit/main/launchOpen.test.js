// NPX-002 (epic 44 §3.2): `ombuto-codebase-insight [path]` opens that
// repository. The argv parser is pure: Electron's argv differs between a
// packaged app, `electron .` (npm start) and the npx launcher (electron
// <packageRoot> ...), and Electron or Chromium add their own switches.
import { describe, it, expect, vi } from 'vitest';
import path from 'node:path';
import {
  parseLaunchPath,
  secondInstancePath,
  createLaunchOpenQueue,
  revealWindow,
} from '../../../src/main/shell/launchOpen.js';

const CWD = path.resolve('/work/here');
const EXE = process.platform === 'win32' ? 'C:\\Program Files\\Electron\\electron.exe' : '/usr/lib/electron/electron';
const PKG = path.resolve('/home/user/.npm/_npx/abc/node_modules/ombuto-codebase-insight');
const REPO = path.resolve('/code/some-repo');

describe('parseLaunchPath', () => {
  describe('`electron .` (npm start -- <path>), defaultApp', () => {
    const opts = { cwd: CWD, defaultApp: true };
    it('returns null without a path', () => {
      expect(parseLaunchPath([EXE, '.'], opts)).toBeNull();
    });
    it('returns an absolute path as given (normalised)', () => {
      expect(parseLaunchPath([EXE, '.', REPO], opts)).toBe(REPO);
    });
    it('resolves a relative path against the launching working directory', () => {
      expect(parseLaunchPath([EXE, '.', '../sibling'], opts)).toBe(path.resolve(CWD, '../sibling'));
      expect(parseLaunchPath([EXE, '.', '.'], opts)).toBe(CWD);
    });
    it('skips the `--` separator npm or a user may leave in', () => {
      expect(parseLaunchPath([EXE, '.', '--', 'repo'], opts)).toBe(path.resolve(CWD, 'repo'));
    });
  });

  describe('launcher (electron <packageRoot> ...), defaultApp', () => {
    const opts = { cwd: CWD, defaultApp: true };
    it('treats the first positional as the app path, not the repository', () => {
      expect(parseLaunchPath([EXE, PKG], opts)).toBeNull();
      expect(parseLaunchPath([EXE, PKG, 'my-repo'], opts)).toBe(path.resolve(CWD, 'my-repo'));
    });
  });

  describe('packaged app, not defaultApp', () => {
    const opts = { cwd: CWD, defaultApp: false };
    it('takes the first positional after the executable', () => {
      expect(parseLaunchPath([EXE], opts)).toBeNull();
      expect(parseLaunchPath([EXE, REPO], opts)).toBe(REPO);
      expect(parseLaunchPath([EXE, 'rel'], opts)).toBe(path.resolve(CWD, 'rel'));
    });
  });

  describe('flags Electron or Chromium add', () => {
    it('ignores switches before and after the app path', () => {
      const argv = [
        EXE,
        '--allow-file-access-from-files',
        '--inspect=9229',
        '.',
        '--original-process-start-time=13371234567890',
        '--enable-features=Foo,Bar',
        REPO,
        '--no-sandbox',
      ];
      expect(parseLaunchPath(argv, { cwd: CWD, defaultApp: true })).toBe(REPO);
    });
    it('ignores the macOS process serial number argument', () => {
      expect(parseLaunchPath([EXE, '-psn_0_12345'], { cwd: CWD, defaultApp: false })).toBeNull();
    });
    it('returns null when only switches follow the app path', () => {
      expect(parseLaunchPath([EXE, '.', '--no-sandbox', '--disable-gpu'], { cwd: CWD, defaultApp: true })).toBeNull();
    });
  });

  it('returns null for empty or missing argv', () => {
    expect(parseLaunchPath([], { cwd: CWD })).toBeNull();
    expect(parseLaunchPath(undefined, { cwd: CWD })).toBeNull();
    expect(parseLaunchPath([EXE, '.', ''], { cwd: CWD, defaultApp: true })).toBeNull();
  });
});

describe('secondInstancePath', () => {
  it('prefers the path the second instance resolved itself (additionalData)', () => {
    expect(
      secondInstancePath({ argv: [EXE, '.', 'ignored'], workingDirectory: CWD, additionalData: { repoPath: REPO }, defaultApp: true }),
    ).toBe(REPO);
  });
  it('a second launch without a path sends repoPath null: nothing to open', () => {
    expect(
      secondInstancePath({ argv: [EXE, '.', 'something'], workingDirectory: CWD, additionalData: { repoPath: null }, defaultApp: true }),
    ).toBeNull();
  });
  it('falls back to argv against the second launch working directory', () => {
    expect(secondInstancePath({ argv: [EXE, '.', 'rel'], workingDirectory: CWD, additionalData: undefined, defaultApp: true })).toBe(
      path.resolve(CWD, 'rel'),
    );
  });
});

describe('createLaunchOpenQueue', () => {
  it('take() returns the requested path once, then null', () => {
    const q = createLaunchOpenQueue();
    q.request(REPO);
    expect(q.take()).toBe(REPO);
    expect(q.take()).toBeNull();
  });
  it('notifies on each request and the latest request wins', () => {
    const notify = vi.fn();
    const q = createLaunchOpenQueue({ notify });
    q.request('/a');
    q.request('/b');
    expect(notify).toHaveBeenCalledTimes(2);
    expect(q.take()).toBe('/b');
  });
  it('ignores an empty request', () => {
    const notify = vi.fn();
    const q = createLaunchOpenQueue({ notify });
    q.request(null);
    q.request('');
    expect(notify).not.toHaveBeenCalled();
    expect(q.take()).toBeNull();
  });
});

describe('revealWindow', () => {
  const win = (minimized) => ({
    isDestroyed: () => false,
    isMinimized: () => minimized,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  });
  it('restores a minimised window, then shows and focuses it', () => {
    const w = win(true);
    expect(revealWindow(w)).toBe(true);
    expect(w.restore).toHaveBeenCalled();
    expect(w.show).toHaveBeenCalled();
    expect(w.focus).toHaveBeenCalled();
  });
  it('does not restore a window that is not minimised', () => {
    const w = win(false);
    revealWindow(w);
    expect(w.restore).not.toHaveBeenCalled();
    expect(w.focus).toHaveBeenCalled();
  });
  it('returns false without a usable window', () => {
    expect(revealWindow(null)).toBe(false);
    expect(revealWindow({ isDestroyed: () => true })).toBe(false);
  });
});
