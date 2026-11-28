// The local AI runtime over IPC (epic 44 §3.3, NPX-005): LOCAL_RUNTIME_STATUS,
// LOCAL_RUNTIME_INSTALL (+ _EVENT) and LOCAL_RUNTIME_INSTALL_CANCEL, see
// src/shared/ipcChannels.js.
//
// - status() is the resolver's answer (bundled / installed / missing) and
//   the pinned version; the paths stay in main.
// - install(sender) is the only way the installer runs: it starts npm and
//   returns at once; npm's lines and the outcome go to every window that
//   asked, like a model download. A runtime that is already there is not
//   installed again.
// - onChange() runs after a successful install, so readiness and the
//   semantic-search status refresh.
//
// Pure of Electron: main passes the resolver and the installer.
import { IPC } from '../../shared/ipcChannels.js';
import { LLAMA_RUNTIME_VERSION } from '../../inference/llamaRuntime.js';

/**
 * @param {object} deps
 * @param {() => {status: string, version: string|null}} deps.resolve  resolveLlamaRuntime bound to the app and userData
 * @param {ReturnType<import('./llamaRuntimeInstaller.js').createLlamaRuntimeInstaller>} deps.installer
 * @param {() => void} [deps.onChange]
 * @param {(...args: any[]) => void} [deps.log]
 */
export function createLlamaRuntimeHandlers({ resolve, installer, onChange = null, log = () => {} } = {}) {
  if (typeof resolve !== 'function') throw new TypeError('createLlamaRuntimeHandlers needs resolve()');
  if (!installer || typeof installer.install !== 'function') throw new TypeError('createLlamaRuntimeHandlers needs an installer');

  /** Windows receiving the running install's events. */
  const subscribers = new Set();

  const runtime = () => {
    try {
      const r = resolve();
      return { status: r?.status ?? 'missing', version: r?.version ?? null };
    } catch {
      return { status: 'missing', version: null };
    }
  };

  const emit = (event) => {
    for (const sender of subscribers) {
      if (typeof sender?.isDestroyed === 'function' && sender.isDestroyed()) {
        subscribers.delete(sender);
        continue;
      }
      try {
        sender.send(IPC.LOCAL_RUNTIME_INSTALL_EVENT, event);
      } catch {
        subscribers.delete(sender);
      }
    }
  };

  function finished(result) {
    if (result?.ok) {
      emit({ type: 'done', runtime: { ...runtime(), pinnedVersion: LLAMA_RUNTIME_VERSION } });
      try {
        onChange?.();
      } catch (err) {
        log('llamaRuntime: onChange failed', err);
      }
    } else if (result?.code === 'cancelled') {
      emit({ type: 'cancelled' });
    } else {
      emit({
        type: 'error',
        code: result?.code ?? 'install_failed',
        message: result?.message ?? 'The install failed.',
        ...(typeof result?.tail === 'string' ? { tail: result.tail } : {}),
      });
    }
    subscribers.clear();
  }

  return {
    /** LOCAL_RUNTIME_STATUS → { status, version, pinnedVersion, installing }. */
    status() {
      return { ...runtime(), pinnedVersion: LLAMA_RUNTIME_VERSION, installing: installer.isRunning() };
    },

    /** LOCAL_RUNTIME_INSTALL → { ok: true, started }; events on LOCAL_RUNTIME_INSTALL_EVENT. */
    install(sender) {
      if (sender && typeof sender.send === 'function') subscribers.add(sender);
      if (installer.isRunning()) return { ok: true, started: false };
      const current = runtime();
      if (current.status !== 'missing') {
        subscribers.clear();
        return { ok: true, started: false, runtime: { ...current, pinnedVersion: LLAMA_RUNTIME_VERSION } };
      }
      installer
        .install({ onLine: (line) => emit({ type: 'line', line }) })
        .then(finished, (err) => finished({ ok: false, code: 'install_failed', message: err?.message ?? String(err) }));
      return { ok: true, started: true };
    },

    /** LOCAL_RUNTIME_INSTALL_CANCEL → true when an install was running. */
    cancel() {
      return installer.cancel() === true;
    },
  };
}
