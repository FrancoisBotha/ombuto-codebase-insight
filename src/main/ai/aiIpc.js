// Handlers behind the epic 10 IPC channels (ASK-007): models, providers and
// Ask. Pure of Electron: main injects the model store, provider settings, the
// providers, the open repo and the Ask runner, so unit tests drive the
// handlers with stubs. See src/shared/ipcChannels.js for the payloads.
//
// - Streams (download progress, Ask events) go only to the window that asked
//   for them, as webContents.send on MODEL_DOWNLOAD_EVENT / ASK_EVENT. A
//   "sender" is that window's webContents: { id, send, isDestroyed, once }.
//   When the window closes ('destroyed') its Asks are cancelled and it stops
//   receiving download progress; the download itself keeps going (the next
//   one resumes from the .partial anyway). A finished stream drops its
//   subscriptions.
// - The renderer never receives a file system path except the model folder
//   (listModels().modelsDir): model rows drop url and filename, download
//   results drop path, the runtime status drops modelPath, and Ask errors have
//   the repo path redacted. Downloads are by registry id only; a URL or
//   anything not in the registry is refused before it reaches the downloader
//   (NFR-027).
// - Remote providers (OpenRouter, Direct API, a non-loopback Ollama endpoint)
//   are never called directly: when one is active, Ask gets the guarded
//   wrapper from guardedSend.providerFor (epic 11 GUARD-004, NFR-019), bound
//   to the Ask's database so guard_log is written there. Guard decisions that
//   need the user (warn, "ask before each request") go to the injected
//   confirmSend(request, { requestId, sender }); without one, such requests
//   are not sent.
import crypto from 'node:crypto';
import path from 'node:path';
import { IPC } from '../../shared/ipcChannels.js';
import { findModel, modelFilename } from '../models/modelRegistry.js';
import { MODEL_STATE } from '../models/modelStore.js';
import { PROVIDER_BADGES, PROVIDER_IDS } from './providers/provider.js';
import { validateOllamaEndpoint } from './providers/ollamaProvider.js';
import { runAsk as defaultRunAsk } from './askGraph.js';

/** The default snippet budget in prompt tokens (NFR-028, revised by ASK-001). */
export const DEFAULT_SNIPPET_BUDGET = 3000;

const MIB = 1024 * 1024;
const SCOPE_MODES = ['restrict', 'boost'];
const DOWNLOAD_CANCELLED = 'CANCELLED';

// The providers these channels can select. The remote providers (OpenRouter,
// Direct API) and a remote Ollama endpoint reach the renderer only once the
// guarded send path (GUARD-004) and its IPC exist; until then they are refused
// here, so nothing can be sent off the machine unguarded.
const IPC_SELECTABLE_PROVIDERS = Object.freeze([PROVIDER_IDS.EMBEDDED, PROVIDER_IDS.OLLAMA]);
const REMOTE_OLLAMA_REFUSED =
  "isn't a loopback address. Only localhost, 127.0.0.1 or ::1 are allowed for Ollama here until remote " +
  'endpoints are routed through the outbound guard.';

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const messageOf = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

/** Replaces every occurrence of each hidden path (and its forward-slash form) in `text`. */
function redact(text, hidden) {
  let out = String(text ?? '');
  for (const p of hidden) {
    if (typeof p !== 'string' || p === '') continue;
    for (const form of new Set([p, p.replace(/\\/g, '/')])) out = out.split(form).join('<repo>');
  }
  return out;
}

/**
 * @param {object} deps
 * @param {object} deps.modelStore         from createModelStore (registry, listModels, download, cancel, delete, ...)
 * @param {string} deps.modelsDir          <userData>/models: the only path the renderer is told
 * @param {object} deps.providerSettings   from createProviderSettingsStore
 * @param {{embedded: object, ollama: object}} deps.providers
 * @param {number} deps.totalMemBytes      this machine's RAM, for "Recommended for this machine"
 * @param {() => ({repoId: string, path: string, headSha: string} | null)} deps.currentRepo
 * @param {(repo: object) => import('better-sqlite3').Database} deps.openAskDb  a writable insight.db; closed after each Ask
 * @param {(options: {limit?: number}) => object[] | null} deps.readHistory      the open repo's answers, newest first
 * @param {typeof defaultRunAsk} [deps.runAsk]
 * @param {() => number} [deps.tokenBudget]
 * @param {() => string} [deps.newRequestId]
 * @param {(fn: () => void) => void} [deps.defer]  runs the Ask after the start reply has gone out
 * @param {ReturnType<import('./guard/guardedSend.js').createGuardedSend>} [deps.guardedSend]  the only way to a remote provider
 * @param {(request: object, context: {requestId: string, sender: object}) => Promise<string>} [deps.confirmSend]
 *        answers a guard confirmation: send_redacted | send_anyway | cancel
 */
export function createAiHandlers({
  modelStore,
  modelsDir,
  providerSettings,
  providers,
  totalMemBytes,
  currentRepo,
  openAskDb,
  readHistory,
  runAsk = defaultRunAsk,
  tokenBudget = () => DEFAULT_SNIPPET_BUDGET,
  newRequestId = () => `ask-${crypto.randomUUID()}`,
  defer = (fn) => setImmediate(fn),
  guardedSend = null,
  confirmSend = null,
} = {}) {
  if (!modelStore || typeof modelStore.listModels !== 'function' || !modelStore.registry) {
    throw new TypeError('createAiHandlers needs the model store');
  }
  if (typeof modelsDir !== 'string' || modelsDir === '') throw new TypeError('createAiHandlers needs the models folder');
  if (!providerSettings || typeof providerSettings.getActiveProvider !== 'function') {
    throw new TypeError('createAiHandlers needs the provider settings store');
  }
  if (!providers?.embedded || !providers?.ollama) throw new TypeError('createAiHandlers needs the embedded and ollama providers');
  if (typeof currentRepo !== 'function') throw new TypeError('createAiHandlers needs currentRepo()');
  if (typeof openAskDb !== 'function') throw new TypeError('createAiHandlers needs openAskDb(repo)');
  if (typeof readHistory !== 'function') throw new TypeError('createAiHandlers needs readHistory(options)');

  const registry = modelStore.registry;
  const knownModel = (modelId) => (typeof modelId === 'string' && modelId !== '' ? findModel(registry, modelId) : null);
  const unknownModel = (modelId) =>
    fail('UNKNOWN_MODEL', 'Only models listed in the bundled registry can be used.', {
      modelId: typeof modelId === 'string' ? modelId : null,
    });

  // --- window tracking ---------------------------------------------------------

  /** sender id → its webContents, for windows we have attached a 'destroyed' listener to. */
  const watched = new Map();
  /** modelId → Set of senders receiving that download's events. */
  const downloadSubscribers = new Map();
  /** requestId → { senderId, sender, controller, ended } */
  const asks = new Map();

  const canSend = (sender) => sender && !(typeof sender.isDestroyed === 'function' && sender.isDestroyed());
  const send = (sender, channel, payload) => {
    if (!canSend(sender)) return;
    try {
      sender.send(channel, payload);
    } catch {
      // The window went away between the check and the send.
    }
  };

  function forgetWindow(senderId) {
    watched.delete(senderId);
    for (const [modelId, set] of downloadSubscribers) {
      for (const s of set) if (s.id === senderId) set.delete(s);
      if (set.size === 0) downloadSubscribers.delete(modelId);
    }
    for (const entry of asks.values()) {
      if (entry.senderId !== senderId) continue;
      entry.detached = true;
      entry.controller.abort();
    }
  }

  function watch(sender) {
    if (!sender || watched.has(sender.id)) return;
    watched.set(sender.id, sender);
    sender.once?.('destroyed', () => forgetWindow(sender.id));
  }

  // --- models ------------------------------------------------------------------

  const totalMemMb = Number.isFinite(totalMemBytes) ? totalMemBytes / MIB : null;

  /** A registry row as the renderer sees it: no download URL, no file name. */
  function modelRow(m) {
    const { url: _url, filename: _filename, ...rest } = m;
    return { ...rest, recommended: totalMemMb === null ? true : m.minRamMb <= totalMemMb };
  }

  const emitDownload = (modelId, event) => {
    for (const sender of downloadSubscribers.get(modelId) ?? []) send(sender, IPC.MODEL_DOWNLOAD_EVENT, event);
  };

  const running = new Set();

  function finishDownload(modelId, result) {
    if (result?.ok) {
      let state = MODEL_STATE.READY;
      try {
        state = modelStore.getState(modelId);
      } catch {
        // keep 'ready'
      }
      emitDownload(modelId, { type: 'done', modelId, state });
    } else if (result?.code === DOWNLOAD_CANCELLED) {
      emitDownload(modelId, { type: 'cancelled', modelId });
    } else {
      emitDownload(modelId, { type: 'error', modelId, code: result?.code ?? 'DOWNLOAD_FAILED', message: result?.error ?? 'The download failed.' });
    }
  }

  // --- providers -----------------------------------------------------------------

  function providerSettingsView() {
    const activeProvider = providerSettings.getActiveProvider();
    return {
      activeProvider,
      badge: PROVIDER_BADGES[activeProvider] ?? null,
      ollama: providerSettings.getOllamaConfig(),
      cpuOnly: providerSettings.getCpuOnly(),
    };
  }

  const loadedModelIdFor = (modelPath) => {
    if (typeof modelPath !== 'string' || modelPath === '') return null;
    const file = path.basename(modelPath.replace(/\\/g, '/')).toLowerCase();
    return registry.models.find((m) => modelFilename(m).toLowerCase() === file)?.id ?? null;
  };

  const backendOf = (gpu) => {
    if (gpu === false) return 'cpu';
    return typeof gpu === 'string' && gpu !== '' ? gpu : null;
  };

  // --- Ask -------------------------------------------------------------------------

  function checkAskRequest(request) {
    if (!isPlainObject(request)) return fail('bad_request', 'Ask needs a question.');
    const question = typeof request.question === 'string' ? request.question.trim() : '';
    if (question === '') return fail('bad_request', 'Ask needs a question.');
    let scope;
    if (request.scope !== undefined && request.scope !== null) {
      const s = request.scope;
      if (!isPlainObject(s) || typeof s.path !== 'string' || s.path.trim() === '') {
        return fail('bad_request', 'The file scope needs a repository-relative path.');
      }
      if (s.mode !== undefined && !SCOPE_MODES.includes(s.mode)) {
        return fail('bad_request', `The file scope mode must be one of ${SCOPE_MODES.join(', ')}.`);
      }
      scope = { path: s.path.trim(), ...(s.mode ? { mode: s.mode } : {}) };
    }
    return { ok: true, question, scope };
  }

  const remoteActive = () => {
    if (guardedSend) return guardedSend.isRemoteActive();
    const id = providerSettings.getActiveProvider();
    return id !== PROVIDER_IDS.EMBEDDED && id !== PROVIDER_IDS.OLLAMA;
  };

  /**
   * The active provider, or a failure explaining why it can't answer yet. A
   * remote provider is returned as { remote: true }: runOne builds its guarded
   * wrapper once the Ask's database is open.
   */
  function activeProvider() {
    if (remoteActive()) {
      if (!guardedSend) return fail('remote_unavailable', 'Remote providers are not available yet. Choose a local provider in Settings → LLM Provider.');
      return { ok: true, remote: true };
    }
    const id = providerSettings.getActiveProvider();
    if (id === PROVIDER_IDS.OLLAMA) {
      if (!providerSettings.getOllamaModel()) {
        return fail('no_ollama_model', 'Choose an Ollama model in Settings → LLM Provider → Local · Ollama first.');
      }
      return { ok: true, provider: providers.ollama };
    }
    const modelId = modelStore.getActiveModelId();
    let state;
    try {
      state = modelStore.getState(modelId);
    } catch {
      state = MODEL_STATE.NOT_DOWNLOADED;
    }
    if (state !== MODEL_STATE.READY) {
      return fail('model_not_downloaded', 'The model is not downloaded yet. Download it in Settings → LLM Provider → Local · Embedded.', {
        modelId,
        state,
      });
    }
    return { ok: true, provider: providers.embedded };
  }

  async function runOne(requestId, entry, repo, question, scope, chosen) {
    const hidden = [repo.path];
    const emit = (event) => {
      if (entry.detached) return;
      if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') entry.ended = true;
      const payload =
        event.type === 'error'
          ? { ...event, error: { ...event.error, message: redact(event.error?.message ?? 'Ask failed.', hidden) } }
          : event;
      send(entry.sender, IPC.ASK_EVENT, { requestId, ...payload });
    };

    let db = null;
    try {
      try {
        db = openAskDb(repo);
      } catch {
        emit({
          type: 'error',
          error: { code: 'no_database', message: 'This repository has no analysis data yet. Wait for the analysis to finish, then ask again.' },
        });
        return;
      }
      const provider = chosen.remote
        ? guardedSend.providerFor({
            db,
            requestKind: 'ask',
            confirm: typeof confirmSend === 'function' ? (request) => confirmSend(request, { requestId, sender: entry.sender }) : undefined,
          })
        : chosen.provider;
      if (!provider) {
        emit({ type: 'error', error: { code: 'provider_changed', message: 'The provider changed while starting. Ask again.' } });
        return;
      }
      const outcome = await runAsk({
        db,
        provider,
        question,
        commitSha: repo.headSha,
        tokenBudget: tokenBudget(),
        ...(scope ? { scope } : {}),
        signal: entry.controller.signal,
        onEvent: emit,
      });
      if (!entry.ended) {
        if (outcome?.status === 'error') emit({ type: 'error', error: outcome.error ?? { code: 'ask_failed', message: 'Ask failed.' } });
        else if (outcome?.status === 'done') emit({ type: 'done', result: outcome });
        else emit({ type: 'cancelled' });
      }
    } catch (err) {
      emit({ type: 'error', error: { code: err?.code ?? 'ask_failed', message: messageOf(err) } });
    } finally {
      asks.delete(requestId);
      try {
        if (db?.open !== false) db?.close?.();
      } catch {
        // already closed
      }
    }
  }

  return {
    // --- models ---------------------------------------------------------------

    /** MODELS_LIST: { modelsDir, totalMemBytes, activeModelId, models: [...] }. */
    listModels() {
      return {
        modelsDir,
        totalMemBytes: Number.isFinite(totalMemBytes) ? totalMemBytes : null,
        activeModelId: modelStore.getActiveModelId(),
        models: modelStore.listModels().map(modelRow),
      };
    },

    /**
     * MODEL_DOWNLOAD (modelId): starts the download and returns at once;
     * progress and the outcome arrive on MODEL_DOWNLOAD_EVENT for this window.
     */
    downloadModel(sender, modelId) {
      const model = knownModel(modelId);
      if (!model) return unknownModel(modelId);
      watch(sender);
      if (!downloadSubscribers.has(model.id)) downloadSubscribers.set(model.id, new Set());
      if (sender) downloadSubscribers.get(model.id).add(sender);
      if (running.has(model.id)) return { ok: true, modelId: model.id, started: false };

      running.add(model.id);
      const onProgress = ({ receivedBytes, totalBytes }) =>
        emitDownload(model.id, { type: 'progress', modelId: model.id, receivedBytes, totalBytes });
      let transfer;
      try {
        transfer = Promise.resolve(modelStore.download(model.id, { onProgress }));
      } catch (err) {
        transfer = Promise.reject(err);
      }
      transfer
        .then(
          (result) => finishDownload(model.id, result),
          (err) => finishDownload(model.id, { ok: false, code: 'DOWNLOAD_FAILED', error: messageOf(err) }),
        )
        .finally(() => {
          running.delete(model.id);
          downloadSubscribers.delete(model.id);
        });
      return { ok: true, modelId: model.id, started: true };
    },

    /** MODEL_DOWNLOAD_CANCEL (modelId): true when a download was running. The .partial is kept. */
    cancelDownload(modelId) {
      if (!knownModel(modelId)) return false;
      return modelStore.cancel(modelId) === true;
    },

    /** MODEL_DELETE (modelId): frees the model in the host when it is the active one, then deletes it. */
    async deleteModel(modelId) {
      const model = knownModel(modelId);
      if (!model) return unknownModel(modelId);
      try {
        if (modelStore.getActiveModelId() === model.id) await providers.embedded.unload?.();
      } catch {
        // A host that is not running has nothing loaded.
      }
      try {
        await modelStore.delete(model.id);
        return { ok: true, modelId: model.id };
      } catch (err) {
        return fail('DELETE_FAILED', `Could not delete ${model.name}: ${messageOf(err)}`, { modelId: model.id });
      }
    },

    /** MODEL_SELECT (modelId): makes it the active embedded model. */
    selectModel(modelId) {
      const model = knownModel(modelId);
      if (!model) return unknownModel(modelId);
      return { ok: true, activeModelId: modelStore.setActiveModelId(model.id) };
    },

    // --- providers --------------------------------------------------------------

    /** PROVIDER_SETTINGS_GET: { activeProvider, badge, ollama: { endpoint, model }, cpuOnly }. */
    getProviderSettings: providerSettingsView,

    /**
     * PROVIDER_SETTINGS_SET ({ activeProvider?, ollama?: { endpoint?, model? }, cpuOnly? }).
     * Validates everything first; nothing is saved unless all of it is valid.
     */
    setProviderSettings(patch) {
      if (!isPlainObject(patch)) return fail('bad_request', 'Provider settings must be an object.');
      const { activeProvider: active, ollama, cpuOnly } = patch;
      if (active !== undefined && !IPC_SELECTABLE_PROVIDERS.includes(active)) {
        return fail('bad_request', `The provider must be one of ${IPC_SELECTABLE_PROVIDERS.join(', ')}.`);
      }
      if (ollama !== undefined && !isPlainObject(ollama)) return fail('bad_request', 'The Ollama settings must be an object.');
      if (ollama?.endpoint !== undefined) {
        const checked = validateOllamaEndpoint(ollama.endpoint);
        if (!checked.ok) return fail(checked.code, checked.message);
        if (checked.remote) return fail('not_loopback', `"${String(ollama.endpoint).trim()}" ${REMOTE_OLLAMA_REFUSED}`);
      }
      if (ollama?.model !== undefined && typeof ollama.model !== 'string') return fail('bad_request', 'The Ollama model must be a string.');
      if (cpuOnly !== undefined && typeof cpuOnly !== 'boolean') return fail('bad_request', '"Use CPU only" must be true or false.');
      try {
        if (ollama?.endpoint !== undefined) providerSettings.setOllamaEndpoint(ollama.endpoint);
        if (ollama?.model !== undefined) providerSettings.setOllamaModel(ollama.model);
        if (cpuOnly !== undefined) providerSettings.setCpuOnly(cpuOnly);
        if (active !== undefined) providerSettings.setActiveProvider(active);
      } catch (err) {
        return fail(err?.code ?? 'bad_request', messageOf(err));
      }
      return { ok: true, settings: providerSettingsView() };
    },

    /** PROVIDER_TEST ({ endpoint?, model? }): tests Ollama with the saved or candidate settings. Never throws. */
    async testProvider(candidate) {
      const args = {};
      if (isPlainObject(candidate)) {
        if (typeof candidate.endpoint === 'string') args.endpoint = candidate.endpoint;
        if (typeof candidate.model === 'string') args.model = candidate.model;
      }
      try {
        return await providers.ollama.test(args);
      } catch (err) {
        return fail('not_reachable', messageOf(err));
      }
    },

    /** PROVIDER_RUNTIME_STATUS: the active provider and the embedded runtime (backend in use, cpuOnly). */
    async runtimeStatus() {
      const active = providerSettings.getActiveProvider();
      const described =
        (guardedSend?.isRemoteActive() ? guardedSend.describe() : null) ??
        (active === PROVIDER_IDS.OLLAMA ? providers.ollama : providers.embedded).describe();
      let status = null;
      try {
        status = await providers.embedded.status();
      } catch {
        status = null;
      }
      return {
        activeProvider: active,
        badge: described.badge ?? PROVIDER_BADGES[active] ?? null,
        model: described.model ?? null,
        running: status?.running === true,
        loaded: status?.loaded === true,
        loadedModelId: status?.loaded ? loadedModelIdFor(status.modelPath) : null,
        generating: status?.generating === true,
        backend: status?.loaded || status?.running ? backendOf(status?.gpu) : null,
        cpuOnly: providerSettings.getCpuOnly(),
        cpuOnlyInUse: status?.loaded ? status.cpuOnly === true : null,
        contextSize: Number.isFinite(status?.contextSize) ? status.contextSize : null,
        threads: Number.isFinite(status?.threads) ? status.threads : null,
      };
    },

    // --- Ask ------------------------------------------------------------------------

    /**
     * ASK_START ({ question, scope?: { path, mode? } }) → { ok: true, requestId } or a failure.
     * Events follow on ASK_EVENT, to this window only, tagged with requestId.
     */
    startAsk(sender, request) {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'Open a repository first.');
      const checked = checkAskRequest(request);
      if (!checked.ok) return checked;
      if (asks.size > 0) return fail('busy', 'An answer is already being written. Stop it or wait for it to finish.');
      const chosen = activeProvider();
      if (!chosen.ok) return chosen;

      watch(sender);
      const requestId = newRequestId();
      const entry = { senderId: sender?.id, sender, controller: new AbortController(), ended: false, detached: false };
      asks.set(requestId, entry);
      defer(() => runOne(requestId, entry, repo, checked.question, checked.scope, chosen));
      return { ok: true, requestId };
    },

    /** ASK_CANCEL (requestId): stops the Ask; only the window that started it can. */
    cancelAsk(sender, requestId) {
      const entry = typeof requestId === 'string' ? asks.get(requestId) : undefined;
      if (!entry || entry.senderId !== sender?.id) return false;
      entry.controller.abort();
      return true;
    },

    /** ASK_HISTORY ({ limit? }): previous answers for the open repo, newest first; null with no repo. */
    askHistory(options) {
      if (!currentRepo()) return null;
      const opts = {};
      if (Number.isFinite(options?.limit) && options.limit > 0) opts.limit = Math.floor(options.limit);
      try {
        return readHistory(opts) ?? [];
      } catch {
        return [];
      }
    },

    /** Running Asks (tests, diagnostics). */
    activeAskCount: () => asks.size,
    /** Windows receiving a download's events (tests, diagnostics). */
    downloadSubscriberCount: (modelId) => downloadSubscribers.get(modelId)?.size ?? 0,

    /** App quit: cancels every running Ask. */
    dispose() {
      for (const entry of asks.values()) entry.controller.abort();
    },
  };
}
