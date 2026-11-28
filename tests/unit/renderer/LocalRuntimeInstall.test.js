// @vitest-environment happy-dom
// NPX-006 (epic 44 §3.3): the "Install local AI runtime" panel. With
// node-llama-cpp missing (npx installs) it says "Local AI runtime not
// installed", the approximate size for this platform and that only the
// built-in model and on-device embeddings need it, and offers "Install local
// AI runtime". Installing streams npm's lines with a Cancel button; success
// emits `installed` so the caller refreshes the provider status; each typed
// error has its own message and next step. A bundled runtime (source builds)
// shows nothing.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import LocalRuntimeInstall from '../../../src/renderer/components/settings/LocalRuntimeInstall.vue';
import {
  runtimeSizeLabel, platformFromNavigator, installErrorView, RUNTIME_NOT_INSTALLED_TITLE, RUNTIME_SCOPE_LINE,
  INSTALL_RUNTIME_LABEL,
} from '../../../src/renderer/lib/localRuntimeModel.js';

function makeBridge({ status = 'missing', installing = false, installResult } = {}) {
  let listeners = [];
  const state = { status };
  const bridge = {
    state,
    emit: (event) => listeners.forEach((l) => l(event)),
    localRuntime: {
      status: vi.fn(async () => ({ status: state.status, version: state.status === 'missing' ? null : '3.22.3', pinnedVersion: '3.22.3', installing })),
      install: vi.fn(async () => installResult ?? { ok: true, started: true }),
      cancel: vi.fn(async () => true),
      onInstallEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
  };
  window.insight = bridge;
  return bridge;
}

let wrapper;
async function mountPanel(props = {}) {
  wrapper = mount(LocalRuntimeInstall, { props });
  await flushPromises();
  return wrapper;
}

const panel = (w) => w.find('[data-local-runtime]');
const action = (w, name) => w.find(`[data-local-runtime-action="${name}"]`);

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
});

describe('LocalRuntimeInstall (NPX-006)', () => {
  it('missing: says the runtime is not installed, with the size, the scope line and the install button', async () => {
    makeBridge();
    const w = await mountPanel({ platform: { os: 'win32', arch: 'x64' } });
    expect(panel(w).exists()).toBe(true);
    expect(panel(w).attributes('data-runtime-state')).toBe('missing');
    expect(w.find('[data-local-runtime-title]').text()).toBe('Local AI runtime not installed');
    expect(w.find('[data-local-runtime-size]').text()).toContain(runtimeSizeLabel({ os: 'win32', arch: 'x64' }));
    expect(w.find('[data-local-runtime-scope]').text()).toContain('only needed for the built-in model and on-device embeddings');
    expect(action(w, 'install').text()).toContain('Install local AI runtime');
    expect(action(w, 'cancel').exists()).toBe(false);
  });

  it('bundled (source builds) or already installed: renders nothing', async () => {
    makeBridge({ status: 'bundled' });
    let w = await mountPanel();
    expect(panel(w).exists()).toBe(false);
    expect(w.text()).not.toContain('Local AI runtime');
    w.unmount();
    makeBridge({ status: 'installed' });
    w = await mountPanel();
    expect(panel(w).exists()).toBe(false);
  });

  it('renders nothing while the status is unknown (no bridge)', async () => {
    const w = await mountPanel();
    expect(panel(w).exists()).toBe(false);
  });

  it('installing: starts the install, streams npm lines and shows Cancel', async () => {
    const b = makeBridge();
    const w = await mountPanel();
    await action(w, 'install').trigger('click');
    await flushPromises();
    expect(b.localRuntime.install).toHaveBeenCalledTimes(1);
    expect(panel(w).attributes('data-runtime-state')).toBe('installing');
    expect(action(w, 'cancel').exists()).toBe(true);
    expect(action(w, 'install').exists()).toBe(false);
    b.emit({ type: 'line', line: 'npm http fetch GET 200 https://registry.npmjs.org/node-llama-cpp' });
    b.emit({ type: 'line', line: 'added 120 packages' });
    await flushPromises();
    const log = w.find('[data-local-runtime-log]');
    expect(log.text()).toContain('npm http fetch GET 200');
    expect(log.text()).toContain('added 120 packages');
  });

  it('joins an install that is already running in another window', async () => {
    const b = makeBridge({ installing: true, installResult: { ok: true, started: false } });
    const w = await mountPanel();
    expect(b.localRuntime.install).toHaveBeenCalledTimes(1);
    expect(panel(w).attributes('data-runtime-state')).toBe('installing');
  });

  it('cancelled: Cancel stops the install and the panel offers the install again', async () => {
    const b = makeBridge();
    const w = await mountPanel();
    await action(w, 'install').trigger('click');
    await flushPromises();
    await action(w, 'cancel').trigger('click');
    await flushPromises();
    expect(b.localRuntime.cancel).toHaveBeenCalledTimes(1);
    b.emit({ type: 'cancelled' });
    await flushPromises();
    expect(panel(w).attributes('data-runtime-state')).toBe('cancelled');
    expect(w.find('[data-local-runtime-title]').text()).toBe('Local AI runtime not installed');
    expect(w.text()).toContain('The install was cancelled');
    expect(action(w, 'install').exists()).toBe(true);
    expect(action(w, 'cancel').exists()).toBe(false);
  });

  it.each([
    ['npm_not_found', /npm was not found/i, /Install Node\.js/],
    ['network_failure', /could not reach the npm registry/i, /network connection/i],
    ['install_failed', /install failed/i, /Try again/],
  ])('failed (%s): shows its own message and next step, and Install again', async (code, title, next) => {
    const b = makeBridge();
    const w = await mountPanel();
    await action(w, 'install').trigger('click');
    await flushPromises();
    b.emit({ type: 'error', code, message: 'main says no', tail: 'npm ERR! last line' });
    await flushPromises();
    expect(panel(w).attributes('data-runtime-state')).toBe('failed');
    const err = w.find('[data-local-runtime-error]');
    expect(err.attributes('data-error-code')).toBe(code);
    expect(err.text()).toMatch(title);
    expect(w.find('[data-local-runtime-next]').text()).toMatch(next);
    expect(action(w, 'install').exists()).toBe(true);
    if (code !== 'npm_not_found') expect(w.text()).toContain('npm ERR! last line');
  });

  it('each typed error reads differently', () => {
    const texts = ['npm_not_found', 'network_failure', 'install_failed'].map((code) => installErrorView({ code }));
    expect(new Set(texts.map((t) => t.title)).size).toBe(3);
    expect(new Set(texts.map((t) => t.next)).size).toBe(3);
    expect(installErrorView({ code: 'something_else' }).code).toBe('install_failed');
  });

  it('a request that fails at once shows the install-failed message', async () => {
    makeBridge({ installResult: { ok: false, code: 'ipc-error', message: 'boom' } });
    const w = await mountPanel();
    await action(w, 'install').trigger('click');
    await flushPromises();
    expect(panel(w).attributes('data-runtime-state')).toBe('failed');
    expect(w.find('[data-local-runtime-error]').attributes('data-error-code')).toBe('install_failed');
  });

  it('installed: success emits installed (the caller refreshes the provider) and the panel says so', async () => {
    const b = makeBridge();
    const w = await mountPanel();
    await action(w, 'install').trigger('click');
    await flushPromises();
    b.state.status = 'installed';
    b.emit({ type: 'done', runtime: { status: 'installed', version: '3.22.3', pinnedVersion: '3.22.3' } });
    await flushPromises();
    expect(w.emitted('installed')).toHaveLength(1);
    expect(panel(w).attributes('data-runtime-state')).toBe('installed');
    expect(action(w, 'install').exists()).toBe(false);
    expect(action(w, 'cancel').exists()).toBe(false);
    expect(w.text()).toContain('Local AI runtime installed');
  });

  it('install() reporting it is already there counts as installed', async () => {
    makeBridge({ installResult: { ok: true, started: false, runtime: { status: 'installed', version: '3.22.3' } } });
    const w = await mountPanel();
    await action(w, 'install').trigger('click');
    await flushPromises();
    expect(w.emitted('installed')).toHaveLength(1);
  });

  it('unsubscribes from install events on unmount', async () => {
    const b = makeBridge();
    const w = await mountPanel();
    w.unmount();
    wrapper = null;
    expect(() => b.emit({ type: 'line', line: 'x' })).not.toThrow();
  });
});

describe('localRuntimeModel (NPX-006)', () => {
  it('the copy', () => {
    expect(RUNTIME_NOT_INSTALLED_TITLE).toBe('Local AI runtime not installed');
    expect(INSTALL_RUNTIME_LABEL).toBe('Install local AI runtime');
    expect(RUNTIME_SCOPE_LINE).toMatch(/only needed for the built-in model and on-device embeddings/);
  });

  it('the size is the large CUDA case on Windows x64 and Linux x64, small elsewhere', () => {
    const big = runtimeSizeLabel({ os: 'win32', arch: 'x64' });
    expect(big).toMatch(/About \d+ MB/);
    expect(runtimeSizeLabel({ os: 'linux', arch: 'x64' })).toMatch(/About \d+ MB/);
    const mac = runtimeSizeLabel({ os: 'darwin', arch: 'arm64' });
    expect(mac).toMatch(/About \d+ MB/);
    expect(mac).not.toBe(big);
    expect(runtimeSizeLabel({ os: 'linux', arch: 'arm64' })).not.toBe(big);
    expect(runtimeSizeLabel(null)).toMatch(/About/);
  });

  it('reads the platform from the navigator', () => {
    expect(platformFromNavigator({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Electron/39', platform: 'Win32' })).toEqual({ os: 'win32', arch: 'x64' });
    expect(platformFromNavigator({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel' }).os).toBe('darwin');
    expect(platformFromNavigator({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64)', platform: 'Linux x86_64' })).toEqual({ os: 'linux', arch: 'x64' });
    expect(platformFromNavigator({ userAgent: 'Mozilla/5.0 (X11; Linux aarch64)', platform: 'Linux aarch64' })).toEqual({ os: 'linux', arch: 'arm64' });
    expect(platformFromNavigator({})).toEqual({ os: null, arch: null });
  });
});
