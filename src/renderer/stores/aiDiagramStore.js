// AI-assisted diagrams in the renderer (AIDIAG-006, epic 18 FR-125..FR-127),
// following the Ask store: one run at a time, kept here so it keeps going while
// another screen is open. Talks to main through insightData's
// generateAiDiagram / cancelAiDiagram / fetchAiDiagram / onAiDiagramEvent
// (AIDIAG-005). The pure helpers are in ../lib/aiDiagramModel.js.
//
//   results  key → the latest stored result (null: none yet), where key is
//            aiRunKey({ kind, scopeRef, question }); an annotation is keyed by
//            the computed diagram it annotates
//   recent   AI diagrams generated this session, for the gallery's AI cards
//   run      the running (or just ended) generation, with its thinking steps
import { defineStore } from 'pinia';
import { ref, reactive } from 'vue';
import { generateAiDiagram, cancelAiDiagram, fetchAiDiagram, onAiDiagramEvent } from '../data/insightData.js';
import { startAiRun, applyAiEvent, aiRunKey } from '../lib/aiDiagramModel.js';

const ENDED = new Set(['done', 'cancelled', 'error', 'unavailable']);
const optionsFor = (req) => (req.kind === 'question' ? { question: req.question } : null);

export const useAiDiagramStore = defineStore('aiDiagrams', () => {
  const results = reactive({});
  const loading = reactive({});
  const recent = ref([]);
  const run = ref(null);
  let unsub = null;

  function onEvent(event) {
    const r = run.value;
    if (!r || !event || ENDED.has(r.status)) return;
    // Before main's reply names the request, the first event names it.
    if (r.requestId !== null && event.requestId !== r.requestId) return;
    const next = applyAiEvent(r, event);
    if (next.status === 'done' && next.result) results[next.key] = next.result;
    run.value = next;
  }

  /** Subscribes to DIAGRAMS_AI_EVENT once. */
  function start() {
    if (!unsub) unsub = onAiDiagramEvent(onEvent);
  }

  function remember(req) {
    if (req.kind === 'annotation') return;
    const key = aiRunKey(req);
    if (recent.value.some((r) => aiRunKey(r) === key)) return;
    recent.value = [...recent.value, { kind: req.kind, scopeRef: req.scopeRef ?? '', question: req.question ?? null }];
  }

  /** Reads the latest stored result (no AI request); caches it under its key. */
  async function load(req) {
    const key = aiRunKey(req);
    loading[key] = true;
    try {
      const r = await fetchAiDiagram(req.kind, req.scopeRef ?? '', optionsFor(req));
      if (r?.ok) results[key] = r.result ?? null;
      else if (!(key in results)) results[key] = null;
      return results[key];
    } finally {
      loading[key] = false;
    }
  }

  /** Whether the run for `key` is going. */
  const isRunning = (key) => Boolean(run.value && run.value.key === key && !ENDED.has(run.value.status));

  /** Starts a generation; progress and the result follow on the event channel. */
  async function generate(req) {
    start();
    if (run.value && !ENDED.has(run.value.status)) return false;
    const request = { kind: req.kind, scopeRef: req.scopeRef ?? '', question: req.kind === 'question' ? req.question : null };
    remember(request);
    const r = startAiRun(request);
    run.value = r;
    const res = await generateAiDiagram(request.kind, request.scopeRef, optionsFor(request));
    if (run.value !== r && run.value?.key !== r.key) return false;
    if (!res?.ok) {
      run.value = { ...run.value, status: 'error', error: { code: res?.code ?? 'diagram_failed', message: res?.message ?? 'The diagram could not be generated.' } };
      return false;
    }
    if (run.value.requestId === null) run.value = { ...run.value, requestId: res.requestId };
    return true;
  }

  /** Cancel: main stops the run and stores nothing; the cancelled event ends it. */
  async function cancel() {
    const r = run.value;
    if (!r || ENDED.has(r.status) || !r.requestId) return false;
    return cancelAiDiagram(r.requestId);
  }

  /** Forget an ended run (dismiss its message). */
  function dismiss() {
    if (run.value && ENDED.has(run.value.status)) run.value = null;
  }

  return { results, loading, recent, run, start, load, generate, cancel, dismiss, isRunning };
});
