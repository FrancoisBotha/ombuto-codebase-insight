// NPX-005: the local AI runtime over IPC. Status reports the resolver's
// answer; install runs only when asked, streams npm's lines and the outcome to
// the requesting window; cancel stops it.
import { describe, it, expect, vi } from 'vitest';
import { createLlamaRuntimeHandlers } from '../../../../src/main/ai/llamaRuntimeIpc.js';
import { IPC } from '../../../../src/shared/ipcChannels.js';
import { LLAMA_RUNTIME_VERSION } from '../../../../src/inference/llamaRuntime.js';

const MISSING = { status: 'missing', version: null, path: null, entry: null };
const INSTALLED = { status: 'installed', version: '3.22.3', path: 'C:/u/runtime/node_modules/node-llama-cpp', entry: 'C:/u/x.js' };

function fakeInstaller() {
  let finish = null;
  let running = false;
  let onLine = null;
  return {
    install: vi.fn((opts = {}) => {
      running = true;
      onLine = opts.onLine;
      return new Promise((resolve) => {
        finish = (r) => {
          running = false;
          resolve(r);
        };
      });
    }),
    cancel: vi.fn(() => running),
    isRunning: () => running,
    line: (l) => onLine?.(l),
    finish: (r) => finish(r),
  };
}

function sender(id = 1) {
  return { id, send: vi.fn(), isDestroyed: () => false, once: vi.fn() };
}

function setup(initial = MISSING) {
  let runtime = initial;
  const installer = fakeInstaller();
  const onChange = vi.fn();
  const handlers = createLlamaRuntimeHandlers({ resolve: () => runtime, installer, onChange });
  return { handlers, installer, onChange, setRuntime: (r) => (runtime = r) };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('LOCAL_RUNTIME_STATUS', () => {
  it('reports the resolver status, version and the pinned version without the paths', () => {
    const { handlers, setRuntime } = setup();
    expect(handlers.status()).toEqual({ status: 'missing', version: null, pinnedVersion: LLAMA_RUNTIME_VERSION, installing: false });
    setRuntime(INSTALLED);
    expect(handlers.status()).toMatchObject({ status: 'installed', version: '3.22.3' });
    expect(handlers.status()).not.toHaveProperty('path');
  });
});

describe('LOCAL_RUNTIME_INSTALL', () => {
  it('never installs unless asked', () => {
    const { installer, handlers } = setup();
    handlers.status();
    expect(installer.install).not.toHaveBeenCalled();
  });

  it('starts the install, streams lines and the done event to the requesting window', async () => {
    const { handlers, installer, onChange, setRuntime } = setup();
    const win = sender();
    expect(handlers.install(win)).toEqual({ ok: true, started: true });
    expect(installer.install).toHaveBeenCalledTimes(1);
    expect(handlers.status().installing).toBe(true);
    installer.line('added 61 packages in 41s');
    expect(win.send).toHaveBeenCalledWith(IPC.LOCAL_RUNTIME_INSTALL_EVENT, { type: 'line', line: 'added 61 packages in 41s' });
    setRuntime(INSTALLED);
    installer.finish({ ok: true });
    await flush();
    expect(win.send).toHaveBeenLastCalledWith(IPC.LOCAL_RUNTIME_INSTALL_EVENT, {
      type: 'done',
      runtime: expect.objectContaining({ status: 'installed', version: '3.22.3' }),
    });
    expect(onChange).toHaveBeenCalled();
  });

  it('joins a running install instead of starting another', () => {
    const { handlers, installer } = setup();
    handlers.install(sender(1));
    expect(handlers.install(sender(2))).toEqual({ ok: true, started: false });
    expect(installer.install).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when the runtime is already there', () => {
    const { handlers, installer } = setup(INSTALLED);
    expect(handlers.install(sender())).toMatchObject({ ok: true, started: false });
    expect(installer.install).not.toHaveBeenCalled();
  });

  it('sends typed errors with the tail of npm output', async () => {
    const { handlers, installer } = setup();
    const win = sender();
    handlers.install(win);
    installer.finish({ ok: false, code: 'install_failed', message: 'npm install failed (exit code 1).', tail: 'npm error x' });
    await flush();
    expect(win.send).toHaveBeenLastCalledWith(IPC.LOCAL_RUNTIME_INSTALL_EVENT, {
      type: 'error',
      code: 'install_failed',
      message: 'npm install failed (exit code 1).',
      tail: 'npm error x',
    });
  });

  it('reports a cancel as cancelled', async () => {
    const { handlers, installer } = setup();
    const win = sender();
    handlers.install(win);
    expect(handlers.cancel()).toBe(true);
    expect(installer.cancel).toHaveBeenCalled();
    installer.finish({ ok: false, code: 'cancelled', message: 'The install was cancelled.' });
    await flush();
    expect(win.send).toHaveBeenLastCalledWith(IPC.LOCAL_RUNTIME_INSTALL_EVENT, { type: 'cancelled' });
  });
});

describe('the local runtime channels', () => {
  const KEYS = ['LOCAL_RUNTIME_STATUS', 'LOCAL_RUNTIME_INSTALL', 'LOCAL_RUNTIME_INSTALL_EVENT', 'LOCAL_RUNTIME_INSTALL_CANCEL'];

  it('are defined, documented, registered by main and mirrored in the preload', async () => {
    const fs = await import('node:fs');
    const read = (rel) => fs.readFileSync(new URL(`../../../../${rel}`, import.meta.url), 'utf8');
    const shared = read('src/shared/ipcChannels.js');
    const header = shared.slice(0, shared.indexOf('export const IPC'));
    const main = read('src/main/main.js');
    const preload = read('src/preload/preload.cjs');
    for (const key of KEYS) {
      expect(typeof IPC[key], key).toBe('string');
      expect(header, key).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));
      expect(preload, key).toContain(`${key}: '${IPC[key]}'`);
      if (key !== 'LOCAL_RUNTIME_INSTALL_EVENT') expect(main, key).toMatch(new RegExp(`ipcMain\\.handle\\(\\s*IPC\\.${key}\\b`));
    }
  });
});
