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
//   are not sent. Main wires it to the GUARD-005 decision broker
//   (./guard/guardDecisions.js), which asks the window that started the Ask.
// - Remote provider settings (epic 11 GUARD-005): with the guarded send path
//   injected, PROVIDER_SETTINGS_SET also selects OpenRouter or the Direct API
//   and accepts a non-loopback Ollama endpoint, and saves the OpenRouter and
//   Direct API config. API keys go in through setApiKey and never come back:
//   key status is booleans only (NFR-020). The OpenRouter model list is
//   fetched in main with the stored key. The privacy mode (the badge: Local ·
//   Embedded, Local · Ollama, OpenRouter, Direct API, Remote · Ollama, and
//   Local CLI · <name> for the epic 13 CLI providers, selectable here with the
//   guarded send path, LCLI-005) is readable, and the injected notifyPrivacyMode(mode) is called whenever a
//   settings change here changes it.
// - Provider readiness (epic 21 HELP-010, FR-149): the privacy mode also carries the
//   provider, the model and a readiness state, computed without sending a prompt: the
//   embedded model file present and verified, a short GET /api/tags on a loopback Ollama
//   with the model listed, the API key present for OpenRouter / the Direct API, the CLI
//   detected (injected detectCli). Probe results are cached and refreshed on a provider
//   or key change, on download progress and on a slow interval (startReadinessMonitor);
//   notifyPrivacyMode is called whenever the payload changes.
// - Each Ask's snippet budget is sized for the provider that will answer it
//   (ASK-011, ./snippetBudget.js): its context (the embedded host's
//   contextSize, Ollama's num_ctx) and, for Embedded, its measured prompt
//   throughput against the NFR-028 target.
// - Semantic search (epic 16 SEMRET-006, FR-100, FR-104): the "Semantic
//   search" switch and the saved default retrieval mode live in the injected
//   settings store. retrievalModes() reports, for the open repo, whether the
//   embedding model is downloaded and the snapshot has vectors, which modes
//   are available (with a reason for each one that isn't) and the effective
//   default mode: the saved one when available, else Hybrid when model and
//   vectors exist, else Lexical. Ask takes an optional retrievalMode override
//   (else the effective default) and gets the embedding model (injected
//   embed) only while semantic search is on and the model is ready; the graph
//   falls back to Lexical itself when it can't search by meaning. askAgain
//   re-runs a stored answer's question in another mode as a new answer.
//   MODELS_LIST also lists the embedding models with their download state.
// - Local LLM only (epic 43 LOCLLM-001): PROVIDER_SETTINGS_GET/SET read and save
//   localLlmOnly (the store moves a remote active provider to embedded when it
//   is turned on). While it is on, selecting OpenRouter, the Direct API or a
//   CLI, or Ollama with a non-loopback endpoint, is refused with code
//   local_only and nothing in the patch is saved; the privacy mode carries
//   localLlmOnly: true; and a remote provider found in the store anyway is
//   refused (local_only) before Ask, summaries or any other caller reach
//   guardedSend, which refuses it too.
// - Investigate with tools (epic 36 TOOLS-008, FR-202, FR-203): ASK_START with
//   investigate: true runs the Investigate graph (./investigateGraph.js) instead
//   of the Ask graph, with the registry as main scopes it and the tools'
//   read-only connection context (injected investigateTools(repo)). The answer
//   and its steps are stored on the Ask's writable connection by the graph; the
//   done result's steps get their stored result rows (readToolCalls), for the
//   Steps list's result table. A remote provider is the guarded wrapper, so
//   every tool result passes its guard node. investigateSupport() answers the
//   active provider's supportsTools() (the guarded send path's for a remote or
//   CLI provider), or the reason it can't answer yet, without sending anything.
import crypto from 'node:crypto';
import path from 'node:path';
import { IPC } from '../../shared/ipcChannels.js';
import { findModel, modelFilename } from '../models/modelRegistry.js';
import { MODEL_STATE } from '../models/modelStore.js';
import { PROVIDER_BADGES, PROVIDER_IDS, REMOTE_OLLAMA_BADGE } from './providers/provider.js';
import { isCliProviderId } from './providers/cli/cliTemplates.js';
import { OLLAMA_TEST_STATUS, OLLAMA_TOOLS_CONTEXT_SIZE, validateOllamaEndpoint } from './providers/ollamaProvider.js';
import {
  ACTIVE_PROVIDERS,
  DIRECT_ACTIVE_PROVIDER,
  DIRECT_PROVIDERS,
  LOCAL_ONLY_ERROR_CODE,
  OPENROUTER_DATA_COLLECTION,
  OPENROUTER_SORTS,
  isRemoteProviderId,
} from '../settings/providerSettingsStore.js';
import { KEY_PROVIDERS } from '../settings/apiKeyStore.js';
import { runAsk as defaultRunAsk } from './askGraph.js';
import { runInvestigate as defaultRunInvestigate } from './investigateGraph.js';
import { listToolCalls } from './answerStore.js';
import { NODE_STEPS } from './askNodes/context.js';
import { createSnippetBudgeter, DEFAULT_SNIPPET_BUDGET, sizeSnippetBudget } from './snippetBudget.js';
import { RETRIEVAL_MODES, isRetrievalMode } from './semanticRetrieval.js';

/** The default snippet budget in prompt tokens (NFR-028, revised by ASK-001); the per-Ask budget never exceeds it. */
export { DEFAULT_SNIPPET_BUDGET };

const MIB = 1024 * 1024;
const SCOPE_MODES = ['restrict', 'boost'];
const DOWNLOAD_CANCELLED = 'CANCELLED';

// The providers these channels can select without the guarded send path. The
// remote providers (OpenRouter, Direct API) and a remote Ollama endpoint are
// selectable only when guardedSend is injected (GUARD-004/005); without it they
// are refused here, so nothing can be sent off the machine unguarded.
const LOCAL_PROVIDERS = Object.freeze([PROVIDER_IDS.EMBEDDED, PROVIDER_IDS.OLLAMA]);
const REMOTE_OLLAMA_REFUSED =
  "isn't a loopback address. Only localhost, 127.0.0.1 or ::1 are allowed for Ollama here until remote " +
  'endpoints are routed through the outbound guard.';

/** The privacy modes the badge shows (FR-075). */
export const PRIVACY_MODES = Object.freeze({
  LOCAL_EMBEDDED: 'local_embedded',
  LOCAL_OLLAMA: 'local_ollama',
  OPENROUTER: 'openrouter',
  DIRECT: 'direct',
  REMOTE_OLLAMA: 'remote_ollama',
  LOCAL_CLI: 'local_cli',
});

/**
 * Whether the active provider can answer (epic 21 FR-149), in the privacy mode payload's readiness.
 * Computed without sending a prompt.
 */
export const PROVIDER_READINESS = Object.freeze({
  READY: 'ready',
  NOT_CONFIGURED: 'not_configured',
  MODEL_MISSING: 'model_missing',
  UNREACHABLE: 'unreachable',
  DOWNLOADING: 'downloading',
  // NPX-005: the embedded provider's model is ready but node-llama-cpp is not installed.
  RUNTIME_MISSING: 'runtime_missing',
});

/** How long the loopback Ollama readiness probe (GET /api/tags) waits. */
export const READINESS_PROBE_TIMEOUT_MS = 1500;
/** The slow readiness refresh (startReadinessMonitor). */
export const READINESS_REFRESH_INTERVAL_MS = 60_000;
// Download progress refreshes readiness at most this often.
const PROGRESS_REFRESH_MS = 1000;

/** Why Semantic and Hybrid can't be chosen right now (the mode control's tooltip, FR-104). */
export const RETRIEVAL_MODE_UNAVAILABLE = Object.freeze({
  no_repo: 'Open a repository first.',
  disabled: 'Semantic search is off. Turn it on in Settings → Analysis → Semantic search.',
  no_model: 'The embedding model is not downloaded. Download it in Settings → Analysis → Semantic search.',
  no_vectors: 'This repository has no vectors yet. Re-analyse it with semantic search on to embed the code.',
  runtime_missing: 'The local AI runtime is not installed. Install it in Settings → Analysis → Semantic search.',
});

/** The error code for "node-llama-cpp is not installed" (NPX-005), as the inference host reports it. */
export const RUNTIME_MISSING = 'runtime_missing';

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
 * @param {typeof defaultRunInvestigate} [deps.runInvestigate]  the Investigate graph (TOOLS-008)
 * @param {(repo: object) => ({tools: {listTools: Function, callTool: Function}, toolsCtx: object}) | null} [deps.investigateTools]
 *        the registry scoped by Settings > AI tool access and callTool's ctx (the tools' read-only connection,
 *        never the Ask's writer); without it Investigate is unavailable
 * @param {(db: import('better-sqlite3').Database, answerId: number) => object[]} [deps.readToolCalls]
 *        a stored answer's steps with their results (default answerStore.listToolCalls)
 * @param {(provider: object, ask: {question: string}) => number | Promise<number>} [deps.tokenBudget]
 *        the snippet budget for an Ask, sized to the provider's context and prompt throughput (ASK-011)
 * @param {() => string} [deps.newRequestId]
 * @param {(fn: () => void) => void} [deps.defer]  runs the Ask after the start reply has gone out
 * @param {ReturnType<import('./guard/guardedSend.js').createGuardedSend>} [deps.guardedSend]  the only way to a remote provider
 * @param {(request: object, context: {requestId: string, sender: object}) => Promise<string>} [deps.confirmSend]
 *        answers a guard confirmation: send_redacted | send_anyway | cancel
 * @param {{getStatus: Function, setKey: Function, removeKey: Function}} [deps.keyStore]  the GUARD-002 key store
 *        (getKey is never called here)
 * @param {(mode: object) => void} [deps.notifyPrivacyMode]  called when the privacy mode changes
 * @param {{getSemanticSearch: Function, setSemanticSearch?: Function, getDefaultRetrievalMode: Function,
 *          setDefaultRetrievalMode?: Function}} [deps.settings]  the app settings store (SEMRET-006); since
 *        epic 33 its values are the defaults for new repositories (the SETTINGS_* getters and setters)
 * @param {(repoId: string) => ({semanticSearch?: boolean, defaultRetrievalMode?: string|null} | null)} [deps.repoPreferences]
 *        the open repo's own Analysis options (repoPreferencesStore resolve, epic 33 REPSET-002); Ask's
 *        semantic search gate and default retrieval mode read them, and fall back to deps.settings without
 * @param {(texts: string[]) => Promise<Float32Array[]>} [deps.embed]  the inference host's embed, for the semantic leg
 * @param {(repo: object, modelId: string) => number} [deps.countVectors]  the open snapshot's vectors for the model
 * @param {(answerId: number) => object|null} [deps.readAnswer]  a stored answer of the open repo ("Ask again with…")
 * @param {() => ({status: 'bundled'|'installed'|'missing', version: string|null})} [deps.resolveRuntime]
 *        where node-llama-cpp is (src/inference/llamaRuntime.js, NPX-005); 'missing' makes the embedded
 *        provider and semantic search report 'runtime_missing'. Without it the runtime counts as present.
 * @param {(id: string) => boolean | Promise<boolean>} [deps.detectCli]  whether a local CLI ('cli:<name>') is
 *        installed, for its readiness (HELP-010); without it a CLI counts as ready
 * @param {number} [deps.readinessTimeoutMs]  the loopback Ollama readiness probe's timeout
 * @param {(repoId: string) => Array<{kind: string, value: string}>} [deps.egressAllowlist]  the repo's expected
 *        services (egressAllowlistStore get), for Ask's destination-inventory context source (EGRS-009)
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
  runInvestigate = defaultRunInvestigate,
  investigateTools = null,
  readToolCalls = listToolCalls,
  tokenBudget = createSnippetBudgeter(),
  newRequestId = () => `ask-${crypto.randomUUID()}`,
  defer = (fn) => setImmediate(fn),
  guardedSend = null,
  confirmSend = null,
  keyStore = null,
  notifyPrivacyMode = null,
  settings = null,
  repoPreferences = null,
  embed = null,
  countVectors = null,
  readAnswer = null,
  detectCli = null,
  resolveRuntime = null,
  readinessTimeoutMs = READINESS_PROBE_TIMEOUT_MS,
  egressAllowlist = null,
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
    const recommended = totalMemMb === null || !Number.isFinite(m.minRamMb) ? true : m.minRamMb <= totalMemMb;
    return { ...rest, recommended };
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

  // The local CLI providers (epic 13) run through guardedSend like the remote
  // ones, so they are selectable only with it (LCLI-005).
  const selectableProviders = guardedSend ? ACTIVE_PROVIDERS : LOCAL_PROVIDERS;
  const has = (name) => typeof providerSettings[name] === 'function';
  const remoteSettingsSupported = () => has('getOpenRouterConfig') && has('getDirectProvider');
  const isRemoteEndpoint = (endpoint) => validateOllamaEndpoint(endpoint).remote === true;

  /** "Local LLM only" (epic 43); false with a store that doesn't have it, true when it can't be read (fails closed). */
  function localOnlyOn() {
    if (!has('getLocalLlmOnly')) return false;
    try {
      return providerSettings.getLocalLlmOnly() === true;
    } catch {
      return true;
    }
  }

  const LOCAL_ONLY_REFUSED = 'is turned off while "Local LLM only" is on. Turn it off in Settings → LLM Provider to use an external LLM service.';

  /** { openrouter, anthropic, openai } booleans, never a key (NFR-020). */
  function keyStatus() {
    let status = null;
    try {
      status = keyStore?.getStatus?.() ?? null;
    } catch {
      status = null;
    }
    return Object.fromEntries(KEY_PROVIDERS.map((p) => [p, status?.[p] === true]));
  }

  function badgeFor(activeProvider, ollamaRemote) {
    if (activeProvider === PROVIDER_IDS.OLLAMA && ollamaRemote) return REMOTE_OLLAMA_BADGE;
    if (activeProvider === DIRECT_ACTIVE_PROVIDER) return PROVIDER_BADGES[PROVIDER_IDS.ANTHROPIC];
    return PROVIDER_BADGES[activeProvider] ?? null;
  }

  function providerSettingsView() {
    const activeProvider = providerSettings.getActiveProvider();
    const ollamaConfig = providerSettings.getOllamaConfig();
    const ollamaRemote = isRemoteEndpoint(ollamaConfig.endpoint);
    const view = {
      activeProvider,
      badge: badgeFor(activeProvider, ollamaRemote),
      ollama: { ...ollamaConfig, remote: ollamaRemote },
      cpuOnly: providerSettings.getCpuOnly(),
    };
    if (has('getLocalLlmOnly')) view.localLlmOnly = localOnlyOn();
    if (remoteSettingsSupported()) {
      const directProvider = providerSettings.getDirectProvider();
      view.openRouter = providerSettings.getOpenRouterConfig();
      view.direct = {
        provider: directProvider,
        model: providerSettings.getDirectModel(directProvider),
        models: Object.fromEntries(DIRECT_PROVIDERS.map((p) => [p, providerSettings.getDirectModel(p)])),
        askBeforeEachRequest: providerSettings.getAskBeforeEachRequest(),
      };
    }
    if (keyStore) view.keys = keyStatus();
    return view;
  }

  // --- privacy mode and provider readiness (FR-075, epic 21 FR-149) --------------

  const R = PROVIDER_READINESS;
  const hasKey = (provider) => keyStatus()[provider] === true;

  /** The OpenRouter routing provider: the one provider the allow-list pins, else null (OpenRouter routes). */
  function openRouterRoutingProvider() {
    if (!has('getOpenRouterConfig')) return null;
    const allowed = providerSettings.getOpenRouterConfig()?.allowedProviders;
    return Array.isArray(allowed) && allowed.length === 1 && typeof allowed[0] === 'string' && allowed[0] !== '' ? allowed[0] : null;
  }

  /** The local AI runtime (NPX-005): { status, version }, or null when main didn't say. */
  function runtimeInfo() {
    if (typeof resolveRuntime !== 'function') return null;
    try {
      const r = resolveRuntime();
      return r && typeof r.status === 'string' ? { status: r.status, version: r.version ?? null } : null;
    } catch {
      return null;
    }
  }

  /** True when node-llama-cpp is neither bundled nor installed. */
  const runtimeMissing = () => runtimeInfo()?.status === 'missing';

  function embeddedReadiness(modelId) {
    let state;
    try {
      state = modelStore.getState(modelId);
    } catch {
      state = MODEL_STATE.NOT_DOWNLOADED;
    }
    if (state === MODEL_STATE.READY) return runtimeMissing() ? R.RUNTIME_MISSING : R.READY;
    if (state === MODEL_STATE.DOWNLOADING) return R.DOWNLOADING;
    return R.MODEL_MISSING; // not downloaded, or present but not verified
  }

  /** GET /api/tags on the loopback endpoint with a short timeout: no prompt is sent. */
  async function probeOllama() {
    const result = await providers.ollama.test({ signal: AbortSignal.timeout(readinessTimeoutMs) });
    if (result?.ok === true) return result.modelAvailable === false ? R.MODEL_MISSING : R.READY;
    if (result?.status === OLLAMA_TEST_STATUS.NO_MODELS) return R.MODEL_MISSING;
    return R.UNREACHABLE;
  }

  /**
   * The active provider as the payload shows it (without readiness), plus its readiness when no
   * probe is needed, or the probe ({ key, run, onError }) that decides it.
   */
  function describeActive() {
    const active = providerSettings.getActiveProvider();
    if (isCliProviderId(active)) {
      const label = PROVIDER_BADGES[active];
      const payload = {
        mode: PRIVACY_MODES.LOCAL_CLI,
        label,
        remote: true,
        provider: active,
        model: label.replace(/^Local CLI · /, ''),
        bypass: has('getCliBypassGuard') && providerSettings.getCliBypassGuard() === true,
      };
      if (typeof detectCli !== 'function') return { payload, readiness: R.READY };
      const run = async () => ((await detectCli(active)) === true ? R.READY : R.NOT_CONFIGURED);
      return { payload, probe: { key: `cli|${active}`, run, onError: R.NOT_CONFIGURED } };
    }
    if (active === PROVIDER_IDS.OPENROUTER) {
      const model = (has('getOpenRouterModel') && providerSettings.getOpenRouterModel()) || null;
      return {
        payload: {
          mode: PRIVACY_MODES.OPENROUTER,
          label: PROVIDER_BADGES[PROVIDER_IDS.OPENROUTER],
          remote: true,
          provider: openRouterRoutingProvider(),
          model,
        },
        readiness: model && hasKey(PROVIDER_IDS.OPENROUTER) ? R.READY : R.NOT_CONFIGURED,
      };
    }
    if (active === DIRECT_ACTIVE_PROVIDER) {
      const provider = has('getDirectProvider') ? providerSettings.getDirectProvider() : PROVIDER_IDS.ANTHROPIC;
      const model = (has('getDirectModel') && providerSettings.getDirectModel(provider)) || null;
      return {
        payload: {
          mode: PRIVACY_MODES.DIRECT,
          label: PROVIDER_BADGES[provider] ?? PROVIDER_BADGES[PROVIDER_IDS.ANTHROPIC],
          remote: true,
          provider,
          model,
        },
        readiness: model && hasKey(provider) ? R.READY : R.NOT_CONFIGURED,
      };
    }
    if (active === PROVIDER_IDS.OLLAMA) {
      const { endpoint, model } = providerSettings.getOllamaConfig();
      const remote = isRemoteEndpoint(endpoint);
      const payload = {
        mode: remote ? PRIVACY_MODES.REMOTE_OLLAMA : PRIVACY_MODES.LOCAL_OLLAMA,
        label: remote ? REMOTE_OLLAMA_BADGE : PROVIDER_BADGES[PROVIDER_IDS.OLLAMA],
        remote,
        provider: PROVIDER_IDS.OLLAMA,
        model: model || null,
      };
      if (!model) return { payload, readiness: R.NOT_CONFIGURED };
      // A remote endpoint is reached only through the outbound guard, never probed from here.
      if (remote) return { payload, readiness: R.READY };
      return { payload, probe: { key: `ollama|${endpoint}|${model}`, run: probeOllama, onError: R.UNREACHABLE } };
    }
    const modelId = modelStore.getActiveModelId() ?? null;
    return {
      payload: {
        mode: PRIVACY_MODES.LOCAL_EMBEDDED,
        label: PROVIDER_BADGES[PROVIDER_IDS.EMBEDDED],
        remote: false,
        provider: PROVIDER_IDS.EMBEDDED,
        model: modelId ? (knownModel(modelId)?.name ?? modelId) : null,
      },
      readiness: embeddedReadiness(modelId),
    };
  }

  /** The last probe result ({ key, readiness }); valid while the probed provider is unchanged. */
  let probeCache = null;
  /** The running probe ({ key, promise }), shared by concurrent refreshes. */
  let probing = null;
  /** The payload (JSON) windows last saw, returned or notified. */
  let lastSent = null;
  let monitor = null;
  let lastProgressRefresh = 0;

  /**
   * The active privacy mode (FR-075, FR-149): { mode, label, remote, provider, model, readiness }.
   * A probed provider (loopback Ollama, a local CLI) answers its cached probe result; until its
   * first probe returns it reports its settings alone (configured → ready), and the probe's
   * answer follows as a PRIVACY_MODE_EVENT when it differs.
   */
  function currentMode() {
    const { payload, readiness, probe } = describeActive();
    // "Local LLM only" (epic 43): reported only while it is on, for the badge.
    const localOnly = localOnlyOn() ? { localLlmOnly: true } : {};
    if (!probe) return { ...payload, readiness, ...localOnly };
    return { ...payload, readiness: probeCache?.key === probe.key ? probeCache.readiness : R.READY, ...localOnly };
  }

  const modeKey = () => {
    try {
      return JSON.stringify(currentMode());
    } catch {
      return null;
    }
  };

  /** Calls notifyPrivacyMode when the payload differs from the one windows last saw. */
  function publishIfChanged() {
    const key = modeKey();
    if (key === null || key === lastSent) return;
    lastSent = key;
    if (typeof notifyPrivacyMode !== 'function') return;
    try {
      notifyPrivacyMode(JSON.parse(key));
    } catch {
      // a closed window must not fail the change
    }
  }

  /** Runs the probe (no prompt is sent), caches its result and publishes a change. Never rejects. */
  function runProbe(probe) {
    if (probing?.key === probe.key) return probing.promise;
    const promise = (async () => {
      let readiness;
      try {
        readiness = await probe.run();
      } catch {
        readiness = probe.onError;
      }
      probeCache = { key: probe.key, readiness: Object.values(R).includes(readiness) ? readiness : probe.onError };
      publishIfChanged();
    })().finally(() => {
      if (probing?.promise === promise) probing = null;
    });
    probing = { key: probe.key, promise };
    return promise;
  }

  /** Re-checks the active provider's readiness (provider change, the slow interval). */
  async function refreshReadiness() {
    let probe = null;
    try {
      probe = describeActive().probe ?? null;
    } catch {
      probe = null;
    }
    if (probe) await runProbe(probe);
    publishIfChanged();
    return currentMode();
  }

  /** PRIVACY_MODE_GET: the cached payload; probes the active provider when it has no result yet. */
  function privacyMode() {
    const { probe } = describeActive();
    if (probe && probeCache?.key !== probe.key) void runProbe(probe);
    publishIfChanged();
    return currentMode();
  }

  /** Runs a settings change, notifies when it changed the mode, and re-checks readiness. */
  function watchingMode(change) {
    if (lastSent === null) lastSent = modeKey();
    const result = change();
    if (result?.ok !== false) {
      publishIfChanged();
      void refreshReadiness().catch(() => {});
    }
    return result;
  }

  /** A download of the active embedded model changes its readiness (start, progress, finish). */
  function downloadChanged(modelId, { throttle = false } = {}) {
    let active = null;
    try {
      active = modelStore.getActiveModelId();
    } catch {
      active = null;
    }
    if (modelId !== active || providerSettings.getActiveProvider() !== PROVIDER_IDS.EMBEDDED) return;
    if (throttle) {
      const now = Date.now();
      if (now - lastProgressRefresh < PROGRESS_REFRESH_MS) return;
      lastProgressRefresh = now;
    }
    publishIfChanged();
  }

  /** Validates the OpenRouter and Direct API parts of a settings patch; a failure or null. */
  function checkRemotePatch(openRouter, direct) {
    if ((openRouter !== undefined || direct !== undefined) && !remoteSettingsSupported()) {
      return fail('bad_request', 'Remote provider settings are not available.');
    }
    if (openRouter !== undefined) {
      if (!isPlainObject(openRouter)) return fail('bad_request', 'The OpenRouter settings must be an object.');
      const { model, routing, allowedProviders } = openRouter;
      if (model !== undefined && typeof model !== 'string') return fail('bad_request', 'The OpenRouter model must be a string.');
      if (routing !== undefined) {
        if (!isPlainObject(routing)) return fail('bad_request', 'The OpenRouter routing must be an object.');
        if (routing.sort !== undefined && !OPENROUTER_SORTS.includes(routing.sort)) {
          return fail('bad_request', `The OpenRouter sort must be one of ${OPENROUTER_SORTS.map((v) => `'${v}'`).join(', ')}.`);
        }
        if (routing.allowFallbacks !== undefined && typeof routing.allowFallbacks !== 'boolean') {
          return fail('bad_request', '"Allow fallbacks" must be true or false.');
        }
        if (routing.dataCollection !== undefined && !OPENROUTER_DATA_COLLECTION.includes(routing.dataCollection)) {
          return fail('bad_request', `The OpenRouter data collection must be one of ${OPENROUTER_DATA_COLLECTION.join(', ')}.`);
        }
      }
      if (allowedProviders !== undefined && (!Array.isArray(allowedProviders) || !allowedProviders.every((p) => typeof p === 'string'))) {
        return fail('bad_request', 'The allowed OpenRouter providers must be a list of strings.');
      }
    }
    if (direct !== undefined) {
      if (!isPlainObject(direct)) return fail('bad_request', 'The Direct API settings must be an object.');
      if (direct.provider !== undefined && !DIRECT_PROVIDERS.includes(direct.provider)) {
        return fail('bad_request', `The Direct API provider must be one of ${DIRECT_PROVIDERS.join(', ')}.`);
      }
      if (direct.model !== undefined && typeof direct.model !== 'string') return fail('bad_request', 'The Direct API model must be a string.');
      if (direct.askBeforeEachRequest !== undefined && typeof direct.askBeforeEachRequest !== 'boolean') {
        return fail('bad_request', '"Ask before each request" must be true or false.');
      }
    }
    return null;
  }

  function applyRemotePatch(openRouter, direct) {
    if (openRouter?.model !== undefined) providerSettings.setOpenRouterModel(openRouter.model);
    if (openRouter?.routing !== undefined) providerSettings.setOpenRouterRouting(openRouter.routing);
    if (openRouter?.allowedProviders !== undefined) providerSettings.setOpenRouterAllowedProviders(openRouter.allowedProviders);
    if (direct?.provider !== undefined) providerSettings.setDirectProvider(direct.provider);
    if (direct?.model !== undefined) providerSettings.setDirectModel(direct.model, direct.provider ?? providerSettings.getDirectProvider());
    if (direct?.askBeforeEachRequest !== undefined) providerSettings.setAskBeforeEachRequest(direct.askBeforeEachRequest);
  }

  /** A key-store error as a failure, with the key scrubbed from the message. */
  function keyFailure(err, key) {
    let message = messageOf(err);
    for (const k of new Set([key, typeof key === 'string' ? key.trim() : null])) {
      if (typeof k === 'string' && k !== '') message = message.split(k).join('[redacted]');
    }
    if (err?.code === 'ENCRYPTION_UNAVAILABLE') return fail('encryption_unavailable', message);
    if (err instanceof TypeError) return fail('bad_request', message);
    return fail('key_store_failed', 'The API key store could not be updated.');
  }

  const checkKeyProvider = (provider) =>
    KEY_PROVIDERS.includes(provider) ? null : fail('bad_request', `The API key provider must be one of ${KEY_PROVIDERS.join(', ')}.`);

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
    const mode = request.retrievalMode;
    if (mode !== undefined && mode !== null && !isRetrievalMode(mode)) {
      return fail('bad_request', `The retrieval mode must be one of ${RETRIEVAL_MODES.join(', ')}.`);
    }
    const investigate = request.investigate;
    if (investigate !== undefined && investigate !== null && typeof investigate !== 'boolean') {
      return fail('bad_request', '"Investigate with tools" must be true or false.');
    }
    return { ok: true, question, scope, retrievalMode: mode ?? null, investigate: investigate === true };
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
      if (localOnlyOn()) {
        return fail(LOCAL_ONLY_ERROR_CODE, `The active provider ${LOCAL_ONLY_REFUSED} Choose a local provider in Settings → LLM Provider.`);
      }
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
    if (runtimeMissing()) {
      return fail(RUNTIME_MISSING, 'The local AI runtime is not installed yet. Install it in Settings → LLM Provider → Local · Embedded.', {
        modelId,
      });
    }
    return { ok: true, provider: providers.embedded };
  }

  // --- semantic search (SEMRET-006) ----------------------------------------------

  const semanticSearchOn = () => {
    try {
      return settings?.getSemanticSearch?.() === true;
    } catch {
      return false;
    }
  };

  const savedDefaultMode = () => {
    try {
      const mode = settings?.getDefaultRetrievalMode?.() ?? null;
      return isRetrievalMode(mode) ? mode : null;
    } catch {
      return null;
    }
  };

  // Ask reads the repo's own values (epic 33 FR-192, REPSET-002). Without
  // repoPreferences, or with no repo open, it falls back to the settings above.

  /** The repo's preferences, or null (no reader, no repo, nothing resolved, a failing read). */
  const preferencesOf = (repo) => {
    if (typeof repoPreferences !== 'function' || !repo?.repoId) return null;
    try {
      const prefs = repoPreferences(repo.repoId);
      return prefs && typeof prefs === 'object' ? prefs : null;
    } catch {
      return null;
    }
  };

  /** The repo's "Semantic search" switch. */
  const repoSemanticSearchOn = (repo) => {
    const prefs = preferencesOf(repo);
    return prefs ? prefs.semanticSearch === true : semanticSearchOn();
  };

  /** The repo's default retrieval mode, or null (automatic). */
  const repoDefaultMode = (repo) => {
    const prefs = preferencesOf(repo);
    if (!prefs) return savedDefaultMode();
    return isRetrievalMode(prefs.defaultRetrievalMode) ? prefs.defaultRetrievalMode : null;
  };

  /** The embedding model in use with its download state, or null when the registry lists none. */
  function embeddingModel() {
    try {
      const m = modelStore.getEmbeddingModel?.() ?? null;
      return m ? { id: m.id, name: m.name ?? m.id, state: m.state ?? MODEL_STATE.NOT_DOWNLOADED } : null;
    } catch {
      return null;
    }
  }

  function vectorCount(repo, modelId) {
    if (!repo || typeof countVectors !== 'function') return 0;
    try {
      const n = countVectors(repo, modelId);
      return Number.isFinite(n) && n > 0 ? n : 0;
    } catch {
      return 0;
    }
  }

  /** The retrieval modes for the open repo (FR-100, FR-104). */
  function retrievalModes() {
    const repo = currentRepo();
    const enabled = repoSemanticSearchOn(repo);
    const model = embeddingModel();
    const modelDownloaded = model?.state === MODEL_STATE.READY;
    const vectorsPresent = modelDownloaded && vectorCount(repo, model.id) > 0;
    const runtime = runtimeInfo();
    const runtimeInstalled = runtime ? runtime.status !== 'missing' : true;
    let code = null;
    if (!repo) code = 'no_repo';
    else if (!enabled) code = 'disabled';
    else if (!modelDownloaded) code = 'no_model';
    else if (!runtimeInstalled) code = RUNTIME_MISSING;
    else if (!vectorsPresent) code = 'no_vectors';
    const reason = code ? RETRIEVAL_MODE_UNAVAILABLE[code] : null;
    const modes = {
      lexical: { available: true, reason: null },
      semantic: { available: reason === null, reason },
      hybrid: { available: reason === null, reason },
    };
    const saved = repoDefaultMode(repo);
    let defaultMode = 'lexical';
    if (saved && modes[saved].available) defaultMode = saved;
    else if (modes.hybrid.available) defaultMode = 'hybrid';
    return {
      repoOpen: Boolean(repo),
      semanticSearchEnabled: enabled,
      embeddingModel: model,
      modelDownloaded,
      vectorsPresent,
      // NPX-005: whether node-llama-cpp is there to embed the question, and
      // why Semantic and Hybrid are unavailable as a code ('runtime_missing'
      // lets the renderer offer "Install local AI runtime").
      runtimeInstalled,
      runtime,
      unavailableCode: code,
      savedDefaultMode: saved,
      defaultMode,
      modes,
    };
  }

  /** The graph's semantic option: the embedding model while the repo's semantic search is on and the model is ready, else null. */
  function semanticFor(repo) {
    if (!repoSemanticSearchOn(repo) || typeof embed !== 'function') return null;
    const model = embeddingModel();
    if (model?.state !== MODEL_STATE.READY || runtimeMissing()) return null;
    return { embed: (texts) => embed(texts), modelId: model.id };
  }

  /** Starts an Ask (ASK_START and ASK_AGAIN): one at a time, events to `sender` only. */
  function beginAsk(sender, repo, { question, scope, retrievalMode, investigate = false }) {
    if (asks.size > 0) return fail('busy', 'An answer is already being written. Stop it or wait for it to finish.');
    if (investigate && typeof investigateTools !== 'function') {
      return fail('investigate_unavailable', 'Investigate with tools is not available. Ask without it.');
    }
    const chosen = activeProvider();
    if (!chosen.ok) return chosen;
    const mode = retrievalMode ?? retrievalModes().defaultMode;
    const semantic = investigate ? null : semanticFor(repo);

    watch(sender);
    const requestId = newRequestId();
    const entry = { senderId: sender?.id, sender, controller: new AbortController(), ended: false, detached: false };
    asks.set(requestId, entry);
    defer(() => runOne(requestId, entry, repo, question, scope, chosen, { retrievalMode: mode, semantic, investigate }));
    return investigate ? { ok: true, requestId, retrievalMode: mode, mode: 'investigate' } : { ok: true, requestId, retrievalMode: mode };
  }

  /** The done result's steps with their stored result rows (the Steps list's table); unchanged when unreadable. */
  function withStepResults(db, result) {
    if (!result || !Number.isInteger(result.answerId) || !Array.isArray(result.steps)) return result;
    let stored = [];
    try {
      stored = readToolCalls(db, result.answerId) ?? [];
    } catch {
      return result;
    }
    const bySeq = new Map(stored.map((t) => [t.seq, t]));
    return { ...result, steps: result.steps.map((s) => (bySeq.has(s.seq) ? { ...s, result: bySeq.get(s.seq).result ?? null } : s)) };
  }

  /**
   * The tool-output budget: Ollama runs tool chats with OLLAMA_TOOLS_CONTEXT_SIZE, so its budget
   * is sized from that context less the tool definitions; other providers keep the Ask budget.
   */
  function investigateBudget(provider, tools, question, askBudget) {
    let id = null;
    try {
      id = provider.describe()?.provider ?? null;
    } catch {
      id = null;
    }
    if (id !== PROVIDER_IDS.OLLAMA) return Math.floor(askBudget);
    let defsTokens = 0;
    try {
      defsTokens = Math.ceil(JSON.stringify(tools.listTools() ?? []).length / 4);
    } catch {
      defsTokens = 0;
    }
    const sized = sizeSnippetBudget({ contextSize: Math.max(1024, OLLAMA_TOOLS_CONTEXT_SIZE - defsTokens), question });
    return Math.max(1, Math.floor(sized.contextLimit ?? sized.tokenBudget));
  }

  /** Runs the Investigate graph for runOne: its events go out as they come, the done result with the step results. */
  async function runInvestigateOne(db, provider, repo, question, budget, entry, emit) {
    const scoped = investigateTools(repo);
    if (!scoped?.tools) {
      emit({ type: 'error', error: { code: 'investigate_unavailable', message: 'Investigate with tools is not available. Ask without it.' } });
      return;
    }
    const outcome = await runInvestigate({
      db,
      provider,
      question,
      commitSha: repo.headSha,
      tools: scoped.tools,
      toolsCtx: scoped.toolsCtx ?? {},
      tokenBudget: investigateBudget(provider, scoped.tools, question, budget),
      signal: entry.controller.signal,
      onEvent: (event) => emit(event.type === 'done' ? { ...event, result: withStepResults(db, event.result) } : event),
    });
    if (!entry.ended) {
      if (outcome?.status === 'error') emit({ type: 'error', error: outcome.error ?? { code: 'investigate_failed', message: 'Investigate failed.' } });
      else if (outcome?.status === 'done') emit({ type: 'done', result: withStepResults(db, outcome) });
      else emit({ type: 'cancelled' });
    }
  }

  async function runOne(requestId, entry, repo, question, scope, chosen, retrieval = {}) {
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
            repoPath: repo.path,
            confirm: typeof confirmSend === 'function' ? (request) => confirmSend(request, { requestId, sender: entry.sender }) : undefined,
          })
        : chosen.provider;
      if (!provider) {
        emit({ type: 'error', error: { code: 'provider_changed', message: 'The provider changed while starting. Ask again.' } });
        return;
      }
      // A cold embedded model loads first, as its own 'Loading model' step
      // (ASK-012, NFR-028), so the one-off load isn't hidden in the budget
      // call below (budgetInfo loads the model to learn the host's context).
      // Ollama and remote providers have no needsLoad and skip this.
      if (typeof provider.needsLoad === 'function' && typeof provider.load === 'function' && provider.needsLoad()) {
        emit({ type: 'node', node: 'loadModel', step: NODE_STEPS.loadModel, attempt: 1 });
        await provider.load();
        if (entry.controller.signal.aborted) {
          if (!entry.ended) emit({ type: 'cancelled' });
          return;
        }
      }
      let budget = tokenBudget(provider, { question });
      if (typeof budget?.then === 'function') budget = await budget;
      if (!Number.isFinite(budget) || budget <= 0) budget = DEFAULT_SNIPPET_BUDGET;
      if (retrieval.investigate) {
        await runInvestigateOne(db, provider, repo, question, budget, entry, emit);
        return;
      }
      let expected = [];
      try {
        const entries = typeof egressAllowlist === 'function' ? egressAllowlist(repo.repoId) : [];
        if (Array.isArray(entries)) expected = entries;
      } catch {
        // no allowlist: the inventory's flags are computed without one
      }
      const outcome = await runAsk({
        db,
        provider,
        question,
        commitSha: repo.headSha,
        tokenBudget: Math.floor(budget),
        ...(scope ? { scope } : {}),
        ...(retrieval.retrievalMode ? { retrievalMode: retrieval.retrievalMode, semantic: retrieval.semantic ?? null } : {}),
        ...(expected.length ? { egressAllowlist: expected } : {}),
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
        // The embedding models (SEMRET-006, FR-100) with their download state;
        // downloaded, cancelled and deleted through the same channels, by id.
        embeddingModels: (modelStore.listEmbeddingModels?.() ?? []).map(modelRow),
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
      const onProgress = ({ receivedBytes, totalBytes }) => {
        emitDownload(model.id, { type: 'progress', modelId: model.id, receivedBytes, totalBytes });
        downloadChanged(model.id, { throttle: true });
      };
      let transfer;
      try {
        transfer = Promise.resolve(modelStore.download(model.id, { onProgress }));
      } catch (err) {
        transfer = Promise.reject(err);
      }
      downloadChanged(model.id);
      transfer
        .then(
          (result) => finishDownload(model.id, result),
          (err) => finishDownload(model.id, { ok: false, code: 'DOWNLOAD_FAILED', error: messageOf(err) }),
        )
        .finally(() => {
          running.delete(model.id);
          downloadSubscribers.delete(model.id);
          downloadChanged(model.id);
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
        downloadChanged(model.id);
        return { ok: true, modelId: model.id };
      } catch (err) {
        return fail('DELETE_FAILED', `Could not delete ${model.name}: ${messageOf(err)}`, { modelId: model.id });
      }
    },

    /** MODEL_SELECT (modelId): makes it the active embedded model. */
    selectModel(modelId) {
      const model = knownModel(modelId);
      if (!model) return unknownModel(modelId);
      return watchingMode(() => ({ ok: true, activeModelId: modelStore.setActiveModelId(model.id) }));
    },

    // --- providers --------------------------------------------------------------

    /**
     * PROVIDER_SETTINGS_GET: { activeProvider, badge, ollama: { endpoint, model, remote }, cpuOnly } plus,
     * with the remote settings store, openRouter, direct and keys (booleans).
     */
    getProviderSettings: providerSettingsView,

    /**
     * PROVIDER_SETTINGS_SET ({ activeProvider?, ollama?: { endpoint?, model? }, cpuOnly?,
     * openRouter?: { model?, routing?, allowedProviders? }, direct?: { provider?, model?, askBeforeEachRequest? } }).
     * Validates everything first; nothing is saved unless all of it is valid.
     */
    setProviderSettings(patch) {
      if (!isPlainObject(patch)) return fail('bad_request', 'Provider settings must be an object.');
      const { activeProvider: active, ollama, cpuOnly, openRouter, direct, localLlmOnly } = patch;
      if (localLlmOnly !== undefined) {
        if (typeof localLlmOnly !== 'boolean') return fail('bad_request', '"Local LLM only" must be true or false.');
        if (!has('setLocalLlmOnly')) return fail('bad_request', '"Local LLM only" is not available.');
      }
      if (active !== undefined && !selectableProviders.includes(active)) {
        return fail('bad_request', `The provider must be one of ${selectableProviders.join(', ')}.`);
      }
      if (ollama !== undefined && !isPlainObject(ollama)) return fail('bad_request', 'The Ollama settings must be an object.');
      let endpointRemote = false;
      if (ollama?.endpoint !== undefined) {
        const checked = validateOllamaEndpoint(ollama.endpoint);
        if (!checked.ok) return fail(checked.code, checked.message);
        if (checked.remote && !guardedSend) return fail('not_loopback', `"${String(ollama.endpoint).trim()}" ${REMOTE_OLLAMA_REFUSED}`);
        endpointRemote = checked.remote === true;
      }
      if (ollama?.model !== undefined && typeof ollama.model !== 'string') return fail('bad_request', 'The Ollama model must be a string.');
      if (cpuOnly !== undefined && typeof cpuOnly !== 'boolean') return fail('bad_request', '"Use CPU only" must be true or false.');
      const remoteProblem = checkRemotePatch(openRouter, direct);
      if (remoteProblem) return remoteProblem;
      // "Local LLM only" as it will be after this patch (epic 43): refuse anything that would send off the machine.
      const localOnlyAfter = localLlmOnly ?? localOnlyOn();
      if (localOnlyAfter) {
        const activeAfter = active ?? providerSettings.getActiveProvider();
        if (active !== undefined && isRemoteProviderId(active)) return fail(LOCAL_ONLY_ERROR_CODE, `${badgeFor(active, false) ?? active} ${LOCAL_ONLY_REFUSED}`);
        const endpointAfterRemote = ollama?.endpoint !== undefined ? endpointRemote : isRemoteEndpoint(providerSettings.getOllamaConfig().endpoint);
        if (activeAfter === PROVIDER_IDS.OLLAMA && endpointAfterRemote) {
          return fail(LOCAL_ONLY_ERROR_CODE, `Ollama on an endpoint that is not on this machine ${LOCAL_ONLY_REFUSED}`);
        }
      }
      return watchingMode(() => {
        try {
          // Turning it off goes first, so a remote provider can be picked in the same patch;
          // turning it on goes last, so it sees the provider this patch leaves active.
          if (localLlmOnly === false) providerSettings.setLocalLlmOnly(false);
          // Leaving Ollama goes first, so a remote endpoint saved in the same patch isn't refused.
          if (active !== undefined && active !== PROVIDER_IDS.OLLAMA) providerSettings.setActiveProvider(active);
          if (ollama?.endpoint !== undefined) providerSettings.setOllamaEndpoint(ollama.endpoint);
          if (ollama?.model !== undefined) providerSettings.setOllamaModel(ollama.model);
          if (cpuOnly !== undefined) providerSettings.setCpuOnly(cpuOnly);
          applyRemotePatch(openRouter, direct);
          if (active === PROVIDER_IDS.OLLAMA) providerSettings.setActiveProvider(active);
          if (localLlmOnly === true) providerSettings.setLocalLlmOnly(true);
        } catch (err) {
          return fail(err?.code ?? 'bad_request', messageOf(err));
        }
        return { ok: true, settings: providerSettingsView() };
      });
    },

    // --- API keys (epic 11 FR-070, NFR-020): keys go in, booleans come out --------

    /** PROVIDER_KEY_STATUS: { openrouter, anthropic, openai } booleans. */
    keyStatus,

    /** PROVIDER_KEY_SET (provider, key): stores or replaces the key → { ok: true, keys } or a failure. */
    setApiKey(provider, key) {
      if (!keyStore || typeof keyStore.setKey !== 'function') return fail('key_store_unavailable', 'The API key store is not available.');
      const bad = checkKeyProvider(provider);
      if (bad) return bad;
      if (typeof key !== 'string' || key.trim() === '') return fail('bad_request', 'The API key must be a non-empty string.');
      // A key makes OpenRouter or the Direct API ready (readiness, FR-149).
      return watchingMode(() => {
        try {
          keyStore.setKey(provider, key);
        } catch (err) {
          return keyFailure(err, key);
        }
        return { ok: true, keys: keyStatus() };
      });
    },

    /** PROVIDER_KEY_REMOVE (provider): deletes the key → { ok: true, keys } or a failure. */
    removeApiKey(provider) {
      if (!keyStore || typeof keyStore.removeKey !== 'function') return fail('key_store_unavailable', 'The API key store is not available.');
      const bad = checkKeyProvider(provider);
      if (bad) return bad;
      return watchingMode(() => {
        try {
          keyStore.removeKey(provider);
        } catch (err) {
          return keyFailure(err);
        }
        return { ok: true, keys: keyStatus() };
      });
    },

    /**
     * PROVIDER_OPENROUTER_MODELS: { ok: true, models } for the model picker, fetched
     * in main with the stored key, or a failure. Never throws.
     */
    async listOpenRouterModels() {
      if (!guardedSend || typeof guardedSend.listOpenRouterModels !== 'function') {
        return fail('remote_unavailable', 'Remote providers are not available yet.');
      }
      try {
        return { ok: true, models: await guardedSend.listOpenRouterModels() };
      } catch (err) {
        return fail(err?.code ?? 'provider_unavailable', messageOf(err));
      }
    },

    /** PRIVACY_MODE_GET: { mode, label, remote, provider, model, readiness } (plus bypass for a local CLI). */
    privacyMode,

    /** Re-checks the active provider's readiness without sending a prompt → the privacy mode. Never rejects. */
    refreshReadiness,

    /**
     * Starts the slow readiness refresh (every intervalMs; a PRIVACY_MODE_EVENT follows a change).
     * Returns its stop function; dispose() stops it too.
     */
    startReadinessMonitor({ intervalMs = READINESS_REFRESH_INTERVAL_MS } = {}) {
      if (monitor) clearInterval(monitor);
      const timer = setInterval(() => {
        refreshReadiness().catch(() => {});
      }, intervalMs);
      timer.unref?.();
      monitor = timer;
      return () => {
        clearInterval(timer);
        if (monitor === timer) monitor = null;
      };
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
      let remoteDescribed = null;
      try {
        remoteDescribed = guardedSend?.isRemoteActive() ? guardedSend.describe() : null;
      } catch {
        remoteDescribed = null; // refused while "Local LLM only" is on
      }
      const described = remoteDescribed ?? (active === PROVIDER_IDS.OLLAMA ? providers.ollama : providers.embedded).describe();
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
        // NPX-005: node-llama-cpp for the embedded provider: { status: 'bundled'|'installed'|'missing', version },
        // when main resolves it.
        ...(typeof resolveRuntime === 'function' ? { localRuntime: runtimeInfo() } : {}),
      };
    },

    // --- Ask ------------------------------------------------------------------------

    /**
     * ASK_START ({ question, scope?: { path, mode? }, retrievalMode?: 'lexical'|'semantic'|'hybrid' })
     * → { ok: true, requestId, retrievalMode } or a failure. Without retrievalMode the effective
     * default mode is used. Events follow on ASK_EVENT, to this window only, tagged with requestId.
     */
    startAsk(sender, request) {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'Open a repository first.');
      const checked = checkAskRequest(request);
      if (!checked.ok) return checked;
      return beginAsk(sender, repo, checked);
    },

    /**
     * ASK_AGAIN ({ answerId, retrievalMode }) → { ok: true, requestId, retrievalMode, sourceAnswerId }
     * or a failure: re-runs a stored answer's question in the given mode ("Ask again with…", FR-104).
     * The result is a new answer; the stored one is left as it is.
     */
    askAgain(sender, request) {
      const repo = currentRepo();
      if (!repo) return fail('no_repo', 'Open a repository first.');
      if (!isPlainObject(request) || !Number.isInteger(request.answerId)) return fail('bad_request', 'Ask again needs an answer id.');
      if (!isRetrievalMode(request.retrievalMode)) {
        return fail('bad_request', `The retrieval mode must be one of ${RETRIEVAL_MODES.join(', ')}.`);
      }
      let stored = null;
      try {
        stored = typeof readAnswer === 'function' ? readAnswer(request.answerId) : null;
      } catch {
        stored = null;
      }
      const question = typeof stored?.question === 'string' ? stored.question.trim() : '';
      if (question === '') return fail('not_found', 'That answer is no longer stored.');
      const started = beginAsk(sender, repo, { question, retrievalMode: request.retrievalMode });
      return started.ok ? { ...started, sourceAnswerId: request.answerId } : started;
    },

    /** ASK_RETRIEVAL_MODES: model downloaded, vectors present, each mode's availability (with reasons) and the effective default. */
    retrievalModes,

    /**
     * ASK_INVESTIGATE_SUPPORT (TOOLS-008, FR-203) -> { supported, reason }: whether the active provider
     * and model take tool calls, for Ask's Investigate switch; reason (the provider's) says why not.
     * Sends no code or question. Never rejects.
     */
    async investigateSupport() {
      const no = (reason) => ({ supported: false, reason: String(reason || 'This provider does not support tool calls.') });
      if (typeof investigateTools !== 'function') return no('Investigate with tools is not available in this build.');
      try {
        const chosen = activeProvider();
        if (!chosen.ok) return no(chosen.message);
        let support;
        if (chosen.remote) {
          if (typeof guardedSend?.supportsTools !== 'function') return no();
          support = await guardedSend.supportsTools();
        } else {
          if (typeof chosen.provider?.supportsTools !== 'function') return no();
          support = await chosen.provider.supportsTools();
        }
        return support?.supported === true ? { supported: true, reason: null } : no(support?.reason);
      } catch (err) {
        return no(messageOf(err));
      }
    },

    // --- Settings → Analysis → Semantic search (SEMRET-006, FR-100) -----------------

    /** SETTINGS_SEMANTIC_SEARCH_GET: the "Semantic search" switch. */
    semanticSearch: () => semanticSearchOn(),

    /** SETTINGS_SEMANTIC_SEARCH_SET (enabled) → the stored boolean, or a failure. Applies from the next run and Ask. */
    setSemanticSearch(enabled) {
      if (typeof enabled !== 'boolean') return fail('bad_request', '"Semantic search" must be true or false.');
      if (typeof settings?.setSemanticSearch !== 'function') return fail('settings_unavailable', 'The settings are not available.');
      return settings.setSemanticSearch(enabled);
    },

    /** SETTINGS_RETRIEVAL_MODE_GET: the saved default retrieval mode, or null (automatic). */
    defaultRetrievalMode: () => savedDefaultMode(),

    /** SETTINGS_RETRIEVAL_MODE_SET (mode | null) → the stored mode (null = automatic), or a failure. */
    setDefaultRetrievalMode(mode) {
      if (mode !== null && !isRetrievalMode(mode)) {
        return fail('bad_request', `The default retrieval mode must be one of ${RETRIEVAL_MODES.join(', ')}, or null.`);
      }
      if (typeof settings?.setDefaultRetrievalMode !== 'function') return fail('settings_unavailable', 'The settings are not available.');
      return settings.setDefaultRetrievalMode(mode);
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

    /**
     * The active provider for a request made without a window (the pipeline's
     * module summaries, AIEXP-002): the local provider, or for a remote one the
     * guarded wrapper bound to `db` with `requestKind`, so it goes through the
     * outbound guard and guard_log like every remote request (NFR-019).
     * Without a confirm callback, a request the guard wants confirmed is not
     * sent; explanations (AIEXP-003) pass one that asks the requesting
     * window. Returns { ok: true, provider } or a failure with the reason.
     *
     * @param {{db: import('better-sqlite3').Database, requestKind?: 'ask'|'explain'|'summary',
     *          confirm?: (request: object) => Promise<string>}} opts
     */
    resolveProvider({ db, requestKind = 'summary', confirm } = {}) {
      const chosen = activeProvider();
      if (!chosen.ok) return chosen;
      if (!chosen.remote) return { ok: true, provider: chosen.provider };
      const provider = guardedSend.providerFor({ db, requestKind, ...(typeof confirm === 'function' ? { confirm } : {}) });
      if (!provider) return fail('provider_changed', 'The provider changed while starting. Try again.');
      return { ok: true, provider };
    },

    /**
     * Whether the active provider can answer now, without a request or a database (the AI
     * diagram types' availability, AIDIAG-005): { ok: true, remote } or the failure
     * resolveProvider would give (model_not_downloaded, no_ollama_model, remote_unavailable).
     */
    providerStatus() {
      const chosen = activeProvider();
      return chosen.ok ? { ok: true, remote: chosen.remote === true } : chosen;
    },

    /** Running Asks (tests, diagnostics). */
    activeAskCount: () => asks.size,
    /** Windows receiving a download's events (tests, diagnostics). */
    downloadSubscriberCount: (modelId) => downloadSubscribers.get(modelId)?.size ?? 0,

    /** App quit: cancels every running Ask. */
    dispose() {
      if (monitor) clearInterval(monitor);
      monitor = null;
      for (const entry of asks.values()) entry.controller.abort();
    },
  };
}
