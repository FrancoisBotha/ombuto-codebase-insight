// Ask the Codebase conversation state (epic 10 FR-063..FR-066). Lives in a
// store, not the view, so an answer keeps streaming while the user looks at
// another screen. Everything goes through the data seam (data/insightData.js):
// startAsk / cancelAsk / onAskEvent for the stream, fetchAskHistory for the
// stored answers, fetchModels / downloadModel / selectModel for the "no model"
// and "use the smaller model" actions, and fetchFileContent for the preview.
// Epic 16 (SEMRET-008, FR-103, FR-104): fetchRetrievalModes for the mode
// control (the effective default, and why Semantic / Hybrid may be disabled),
// a per-question mode override sent with startAsk, askAgain for "Ask again
// with…" (the new answer sits beside the one it re-runs), and each answer's
// retrieval mode, snippets (with their leg) and lexical-fallback notice.
// Epic 36 (TOOLS-008, FR-202, FR-203): the "Investigate with tools" switch
// (remembered per repo; disabled with the reason from fetchInvestigateSupport
// when the provider can't call tools), investigate: true on startAsk, the
// streamed 'step' events and each investigate answer's tool steps.
import { defineStore } from 'pinia';
import { computed, reactive, ref, watch } from 'vue';
import {
  startAsk, cancelAsk, onAskEvent, fetchAskHistory, fetchModels, fetchProviderSettings,
  downloadModel, selectModel, onModelDownloadEvent, fetchFileContent, fetchGuardLogIdForAnswer,
  fetchRetrievalModes, askAgain, fetchInvestigateSupport,
} from '../data/insightData.js';
import { useRepoStore } from './repoStore.js';
import { usePrivacyStore } from './privacyStore.js';
import { investigateSwitch, rememberedInvestigate, rememberInvestigate } from '../lib/investigateModel.js';
import {
  answerMessage, errorMessage, userMessage, historyToMessages, modelPill, needsModelDownload,
  defaultModel, findModel, SMALL_MODEL_ID, effectiveMode, askAgainModes, stepLabel,
} from '../lib/askModel.js';
import { progressPercent } from '../lib/localAiModel.js';

const HISTORY_LIMIT = 50;

export const useAskStore = defineStore('ask', () => {
  const messages = ref([]);
  /** The running Ask: { requestId, answer (message), question, scope } or null. */
  const running = ref(null);
  /** True between pressing Ask and main's start reply. */
  const starting = ref(false);
  const settings = ref(null);
  const models = ref(null);
  /** Composer: the text and the optional file scope (FR-066). */
  const input = ref('');
  const scope = ref(null);
  /** A model download started from Ask: { modelId, percent, selectWhenDone, error }. */
  const download = ref(null);
  /** The preview pane: the cited file and lines. */
  /** ASK_RETRIEVAL_MODES for the open repo (null until loaded or when unavailable). */
  const retrievalModes = ref(null);
  /** The mode chosen on the control for the next question; null = the effective default. */
  const modeOverride = ref(null);
  /** ASK_INVESTIGATE_SUPPORT: { supported, reason } for the active provider; null until checked. */
  const investigateSupport = ref(null);
  /** The switch as the user left it for the open repo (remembered per repo). */
  const investigateWanted = ref(false);
  const repoStore = useRepoStore();
  const repoId = () => repoStore.repo?.repoId ?? null;
  const preview = reactive({ path: '', startLine: 0, endLine: 0, code: '', language: null, loading: false, missing: false, key: 0 });

  let unsubAsk = null;
  let unsubDownload = null;

  const busy = computed(() => starting.value || running.value !== null);
  const pill = computed(() => modelPill({ settings: settings.value, models: models.value }));
  const noModel = computed(() => needsModelDownload({ settings: settings.value, models: models.value }));
  /** The mode the control shows: the override while it's available, else the effective default. */
  const mode = computed(() => effectiveMode(retrievalModes.value, modeOverride.value));
  /** The switch: { on, disabled, tip }; on only while the provider supports tools. */
  const investigate = computed(() => investigateSwitch(investigateSupport.value, investigateWanted.value));

  async function refreshInvestigateSupport() {
    investigateSupport.value = await fetchInvestigateSupport();
  }

  /** Turns Investigate with tools on or off for the open repo (ignored while disabled). */
  function setInvestigate(on) {
    if (investigate.value.disabled) return false;
    investigateWanted.value = on === true;
    rememberInvestigate(repoId(), investigateWanted.value);
    return true;
  }

  const lastAnswer = computed(() => [...messages.value].reverse().find((m) => m.kind === 'ai' && m.status === 'done') ?? null);

  async function refreshRetrievalModes() {
    retrievalModes.value = await fetchRetrievalModes();
  }

  /** The mode control: overrides the mode for the next question (unavailable modes are ignored). */
  function setMode(next) {
    if (effectiveMode(retrievalModes.value, next) !== next) return false;
    modeOverride.value = next;
    return true;
  }

  /** The modes an answer can be asked again with (none while an answer is being written). */
  const againModes = (answer) =>
    busy.value || !Number.isSafeInteger(answer?.answerId) || answer?.mode === 'investigate'
      ? []
      : askAgainModes(retrievalModes.value, answer.retrievalMode);

  async function refreshProvider() {
    const [s, m] = await Promise.all([fetchProviderSettings(), fetchModels()]);
    settings.value = s;
    models.value = m;
  }

  // TOOLS-010: the provider badge's privacy mode changes as soon as the user
  // switches provider. Re-read settings and tool support so the reliability
  // notice and the Investigate switch follow without reopening Ask.
  const privacy = usePrivacyStore();
  watch(
    () => privacy.mode,
    (mode, prev) => {
      if (!mode || !prev) return;
      if (mode.mode === prev.mode && mode.provider === prev.provider && mode.remote === prev.remote) return;
      void refreshProvider();
      void refreshInvestigateSupport();
    },
  );

  /** Called when Ask opens: subscribes once, reloads the provider and the stored answers (FR-064). */
  async function open() {
    if (!unsubAsk) unsubAsk = onAskEvent(onEvent);
    if (!unsubDownload) unsubDownload = onModelDownloadEvent(onDownloadEvent);
    const historyP = fetchAskHistory({ limit: HISTORY_LIMIT });
    const modesP = refreshRetrievalModes();
    investigateWanted.value = rememberedInvestigate(repoId());
    const supportP = refreshInvestigateSupport();
    await refreshProvider();
    await modesP;
    await supportP;
    const history = await historyP;
    if (!busy.value) {
      // Errors and stopped answers aren't stored; keep them only until the next reopen.
      messages.value = historyToMessages(history);
      // The view remounts per repo, so the preview starts over on the newest answer's first valid citation.
      Object.assign(preview, { path: '', startLine: 0, endLine: 0, code: '', language: null, loading: false, missing: false });
      const cite = lastAnswer.value?.citations?.find((c) => c.isValid);
      if (cite) pickCite(cite);
    }
  }

  /** Releases the subscriptions (store disposal, tests). */
  function close() {
    unsubAsk?.();
    unsubDownload?.();
    unsubAsk = null;
    unsubDownload = null;
  }

  function onEvent(ev) {
    const run = running.value;
    if (!ev || !run || ev.requestId !== run.requestId) return;
    const answer = run.answer;
    switch (ev.type) {
      case 'node': {
        for (const s of answer.steps) s.done = true;
        if (ev.step === 'retrying' || (ev.attempt ?? 1) > answer.attempt) {
          answer.attempt = ev.attempt ?? answer.attempt + 1;
          answer.text = '';
        }
        // Investigate: each model turn writes its text again.
        if ((ev.turn ?? 1) > answer.turn) {
          answer.turn = ev.turn;
          answer.text = '';
        }
        const label = stepLabel(ev.step, ev);
        answer.steps.push({ node: ev.node, step: ev.step, attempt: ev.attempt ?? 1, label, done: false });
        if (ev.step === 'lexical_fallback') answer.fallback = label;
        break;
      }
      case 'step': {
        // Investigate (TOOLS-008): a finished tool call, streamed as "Step N · tool · rows".
        const step = ev.step ?? {};
        for (const s of answer.steps) s.done = true;
        answer.steps.push({ node: 'runTools', step: 'tool_step', label: step.label || stepLabel('tool_step', step), done: true });
        answer.toolSteps.push(step);
        break;
      }
      case 'token': {
        if ((ev.attempt ?? 1) > answer.attempt) {
          answer.attempt = ev.attempt;
          answer.text = '';
        }
        if ((ev.turn ?? 1) > answer.turn) {
          answer.turn = ev.turn;
          answer.text = '';
        }
        answer.text += ev.token ?? '';
        break;
      }
      case 'done': {
        const r = ev.result ?? {};
        Object.assign(answer, {
          status: 'done', text: r.answer ?? answer.text, citations: r.citations ?? [], filesRead: r.filesRead ?? null,
          linesRead: r.linesRead ?? null, provider: r.provider ?? null, model: r.model ?? null, answerId: r.answerId,
          retrievalMode: r.retrievalMode ?? answer.retrievalMode, snippets: Array.isArray(r.snippets) ? r.snippets : [],
          mode: r.mode === 'investigate' ? 'investigate' : answer.mode,
          toolSteps: Array.isArray(r.steps) ? r.steps : answer.toolSteps,
          stepCitations: Array.isArray(r.stepCitations) ? r.stepCitations : [],
        });
        running.value = null;
        const cite = answer.citations.find((c) => c.isValid);
        if (cite) pickCite(cite);
        linkGuardLog(answer);
        break;
      }
      case 'cancelled': {
        answer.status = 'cancelled';
        running.value = null;
        break;
      }
      case 'error': {
        const idx = messages.value.findIndex((m) => m.id === answer.id);
        const err = errorMessage(ev.error, run.question, run.scope);
        if (idx >= 0 && !answer.text) messages.value.splice(idx, 1, err);
        else {
          answer.status = 'cancelled';
          messages.value.push(err);
        }
        running.value = null;
        if (err.errorKind === 'no_model') refreshProvider();
        break;
      }
      default:
        break;
    }
  }

  /**
   * FR-074 (GUARD-008): a fresh answer's guard log entry, for its "What was
   * sent" link. Remote answers have one; local answers resolve to null.
   */
  async function linkGuardLog(answer) {
    if (!Number.isSafeInteger(answer.answerId)) return;
    const id = await fetchGuardLogIdForAnswer(answer.answerId);
    if (Number.isSafeInteger(id) && id > 0) answer.guardLogId = id;
  }

  /** FR-063: asks a question, optionally scoped to one file (FR-066). */
  async function ask(question, askScope) {
    const text = typeof question === 'string' ? question.trim() : '';
    if (!text || busy.value) return false;
    const s = askScope?.path ? { path: askScope.path } : null;
    starting.value = true;
    messages.value.push(userMessage(text, s));
    input.value = '';
    scope.value = null;
    // Only a choice on the mode control is sent; otherwise main uses the effective default.
    const override = modeOverride.value && modeOverride.value === mode.value ? modeOverride.value : null;
    const request = s ? { question: text, scope: s } : { question: text };
    if (override) request.retrievalMode = override;
    // Only a switch that is on (so the provider supports tools) asks for Investigate.
    const investigating = investigate.value.on === true;
    if (investigating) request.investigate = true;
    try {
      const res = await startAsk(request);
      if (!res?.ok) {
        messages.value.push(errorMessage(res, text, s));
        if (res?.code === 'model_not_downloaded') await refreshProvider();
        return false;
      }
      const answer = reactive(answerMessage({ question: text, retrievalMode: res.retrievalMode ?? mode.value, mode: investigating ? 'investigate' : 'ask' }));
      messages.value.push(answer);
      running.value = { requestId: res.requestId, answer: messages.value[messages.value.length - 1], question: text, scope: s };
      return true;
    } finally {
      starting.value = false;
    }
  }

  /**
   * FR-104: "Ask again with…" — re-runs a stored answer's question in another mode.
   * The new answer goes beside the one it re-runs (after any earlier re-runs of it).
   */
  async function askAgainWith(source, retrievalMode) {
    if (busy.value || !Number.isSafeInteger(source?.answerId)) return false;
    const rootId = source.againOf ?? source.id;
    starting.value = true;
    try {
      const res = await askAgain({ answerId: source.answerId, retrievalMode });
      if (!res?.ok) {
        messages.value.push(errorMessage(res, source.question, null));
        return false;
      }
      let at = -1;
      messages.value.forEach((m, i) => { if (m.id === rootId || m.againOf === rootId) at = i; });
      const answer = reactive(answerMessage({ question: source.question, retrievalMode: res.retrievalMode ?? retrievalMode, againOf: rootId }));
      const idx = at >= 0 ? at + 1 : messages.value.length;
      messages.value.splice(idx, 0, answer);
      running.value = { requestId: res.requestId, answer: messages.value[idx], question: source.question, scope: null };
      return true;
    } finally {
      starting.value = false;
    }
  }

  /** Sends the composer's text with its scope. */
  const send = () => ask(input.value, scope.value);

  /** FR-063: Stop. */
  async function stop() {
    const run = running.value;
    if (!run) return false;
    return cancelAsk(run.requestId);
  }

  /** Retry from an error card: drops the card and asks the same question again. */
  function retry(errorMsg) {
    messages.value = messages.value.filter((m) => m.id !== errorMsg.id);
    return ask(errorMsg.question, errorMsg.scope);
  }

  /** FR-065: loads the cited lines into the preview with the range highlighted. Invalid citations don't open. */
  async function pickCite(c) {
    if (!c?.isValid && c?.valid !== true) return;
    const path = c.path;
    const startLine = c.startLine;
    const endLine = c.endLine;
    const samePath = preview.path === path && !preview.missing;
    Object.assign(preview, { path, startLine, endLine, key: preview.key + 1 });
    if (samePath && preview.code) return;
    preview.loading = true;
    const f = await fetchFileContent(path);
    if (preview.path !== path) return;
    Object.assign(preview, {
      loading: false,
      code: typeof f?.content === 'string' ? f.content : '',
      language: f?.language ?? null,
      missing: typeof f?.content !== 'string',
    });
  }

  const isPreviewed = (c) => Boolean(c?.isValid) && preview.path === c.path && preview.startLine === c.startLine && preview.endLine === c.endLine;

  // --- model actions from the error states ---------------------------------------

  async function startDownload(modelId, selectWhenDone = false) {
    download.value = { modelId, percent: 0, selectWhenDone, error: null };
    const res = await downloadModel(modelId);
    if (!res?.ok) download.value = { modelId, percent: 0, selectWhenDone, error: res?.message ?? 'The download failed.' };
    return res;
  }

  /** "Download Qwen2.5-Coder 3B (≈2 GB)": the registry default, made active when done. */
  const downloadDefault = () => {
    const m = defaultModel(models.value);
    return startDownload(m.id, models.value?.activeModelId !== m.id);
  };

  async function useModel(modelId) {
    const res = await selectModel(modelId);
    await refreshProvider();
    messages.value = messages.value.filter((m) => !(m.kind === 'error' && ['load_failed', 'oom', 'no_model'].includes(m.errorKind)));
    return res;
  }

  /** Model failed to load / out of memory: switch to the 1.5B model, downloading it first if needed. */
  function useSmallerModel() {
    const m = findModel(models.value, SMALL_MODEL_ID);
    if (m?.state === 'ready') return useModel(SMALL_MODEL_ID);
    return startDownload(SMALL_MODEL_ID, true);
  }

  async function onDownloadEvent(ev) {
    const d = download.value;
    if (!ev || !d || ev.modelId !== d.modelId) return;
    if (ev.type === 'progress') d.percent = progressPercent(ev.receivedBytes, ev.totalBytes);
    else if (ev.type === 'done') {
      download.value = null;
      if (d.selectWhenDone) await useModel(d.modelId);
      else {
        await refreshProvider();
        messages.value = messages.value.filter((m) => !(m.kind === 'error' && m.errorKind === 'no_model'));
      }
    } else if (ev.type === 'cancelled') download.value = null;
    else if (ev.type === 'error') d.error = ev.message ?? 'The download failed.';
  }

  /** FR-066: a pre-filled question scoped to a file. */
  function prefill({ question, path } = {}) {
    if (typeof question === 'string') input.value = question;
    scope.value = path ? { path } : null;
  }

  return {
    messages, running, starting, busy, settings, models, input, scope, download, preview, pill, noModel, lastAnswer,
    retrievalModes, modeOverride, mode, investigate, investigateSupport, setInvestigate, refreshInvestigateSupport,
    open, close, ask, send, stop, retry, pickCite, isPreviewed, downloadDefault, useSmallerModel, prefill, refreshProvider,
    refreshRetrievalModes, setMode, againModes, askAgainWith,
  };
});
