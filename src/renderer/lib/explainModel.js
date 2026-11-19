// View model for the Hotspots inspector's "Explain This Hotspot" AI block
// (epic 12 AIEXP-004: FR-076, FR-081, NFR-021). Pure helpers plus a small
// explainer that runs the prototype states idle → loading → result, keeps a
// per-path cache so a reselected file shows its explanation at once, and turns
// guard blocks, cancels and provider failures into an inline error.
//
// Explanations come from the data seam (fetchExplanation / generateExplanation
// / regenerateExplanation in data/insightData.js): { bodyMd, provider, model,
// commitSha, createdAt, ... }. The body always carries a 💡 suggestion line
// (src/main/ai/explanations.js withSuggestionLine). AI text is only ever shown
// in the AI block; computed fields (report_hotspot.reason, metrics) are
// rendered elsewhere and never replaced by it.

export const EXPLAIN_STATUS = Object.freeze({ IDLE: 'idle', LOADING: 'loading', DONE: 'done', ERROR: 'error' });

/** Store value that asks the Hotspots screen to explain the selected file (⌘E, the command palette). */
export const EXPLAIN_REQUEST = 'request';

const PROVIDER_LABELS = Object.freeze({
  embedded: 'On-device',
  ollama: 'Ollama',
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  'cli:claude': 'Claude CLI',
  'cli:codex': 'Codex CLI',
  'cli:gemini': 'Gemini CLI',
});

export const aiProviderLabel = (p) => PROVIDER_LABELS[p] ?? String(p ?? '—');

const SUGGESTION_LINE = /^\s*💡\s*(?:suggestion\s*:\s*)?(.*)$/iu;

/** Splits the stored body into the explanation and its 💡 suggestion line (null when there is none). */
export function splitSuggestion(bodyMd) {
  const lines = String(bodyMd ?? '').split('\n');
  let suggestion = null;
  const rest = [];
  for (const line of lines) {
    const m = suggestion === null ? SUGGESTION_LINE.exec(line) : null;
    if (m) suggestion = m[1].trim();
    else rest.push(line);
  }
  return { text: rest.join('\n').trim(), suggestion };
}

const isoDate = (sec) => (Number.isFinite(sec) ? new Date(sec * 1000).toISOString().slice(0, 10) : '—');

/** The AI label line: provider, model, short commit and date (NFR-021). */
export function explanationMeta(e) {
  const provider = aiProviderLabel(e?.provider);
  const model = e?.model || '—';
  const commit = e?.commitSha ? String(e.commitSha).slice(0, 7) : '—';
  const date = isoDate(e?.createdAt);
  return { label: 'AI', provider, model, commit, date, line: `AI · ${provider} · ${model} · commit ${commit} · ${date}` };
}

/** The inline message for a failed explanation request. */
export function explainFailureMessage(f) {
  const msg = typeof f?.message === 'string' && f.message.trim() ? f.message.trim() : '';
  switch (f?.code) {
    case 'guard_blocked':
      return 'Blocked by the outbound guard. Nothing was sent.' + (msg && !/guard/i.test(msg) ? ` ${msg}` : '');
    case 'guard_failed_closed':
      // FR-086: the Local-LLM check could not run; main's message is the reason.
      return msg && msg !== 'The outbound guard could not check this request, so nothing was sent.'
        ? `Blocked: the local-LLM guard check couldn’t run, so nothing was sent. ${msg}`
        : 'The outbound guard could not check the request, so nothing was sent.';
    case 'cancelled':
      return 'Cancelled. Nothing was sent.';
    case 'provider_failed':
      return `The AI provider failed: ${msg || 'no details'}.`.replace(/\.\.$/, '.');
    case 'empty_answer':
      return 'The model returned an empty answer. Try again.';
    case 'busy':
      return msg || 'Another AI request is running. Try again when it finishes.';
    case 'no-bridge':
    case 'ipc-error':
      return 'AI explanations are not available here.';
    default:
      return msg || 'Could not explain this hotspot.';
  }
}

/** The AI block's view model for one explainer state. */
export function explainBlock(state = {}) {
  const status = state.status ?? EXPLAIN_STATUS.IDLE;
  const e = state.explanation ?? null;
  const loading = status === EXPLAIN_STATUS.LOADING;
  const done = !loading && !!e && (status === EXPLAIN_STATUS.DONE || status === EXPLAIN_STATUS.ERROR);
  const { text, suggestion } = done ? splitSuggestion(e.bodyMd) : { text: '', suggestion: null };
  return {
    idle: !loading && !done,
    loading,
    done,
    generateLabel: 'Generate',
    text,
    suggestion,
    meta: done ? explanationMeta(e) : null,
    error: status === EXPLAIN_STATUS.ERROR ? explainFailureMessage(state.error) : null,
  };
}

/** ⌘E / Ctrl+E, without Shift or Alt (⌘⇧E is Export report). */
export function isExplainShortcut(e) {
  return !!(e && (e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && String(e.key ?? '').toLowerCase() === 'e');
}

const initial = (path) => ({ path, status: EXPLAIN_STATUS.IDLE, explanation: null, error: null });

/**
 * The selected hotspot's explanation flow.
 * @param {{ fetchCached: (path: string) => Promise<object>, generate: (path: string) => Promise<object>,
 *           regenerate: (path: string) => Promise<object>, onChange?: (state: object) => void }} deps
 */
export function createHotspotExplainer({ fetchCached, generate, regenerate, onChange = () => {} }) {
  const cache = new Map();
  let state = initial(null);
  let seq = 0;
  const set = (s) => {
    state = s;
    onChange(s);
  };

  async function select(path) {
    const s = ++seq;
    const hit = path ? cache.get(path) : null;
    set(hit ? { ...initial(path), status: EXPLAIN_STATUS.DONE, explanation: hit } : initial(path));
    if (!path) return;
    let r = null;
    try {
      r = await fetchCached(path);
    } catch {
      r = null;
    }
    if (s !== seq || !r?.ok) return;
    if (r.explanation) {
      cache.set(path, r.explanation);
      set({ ...initial(path), status: EXPLAIN_STATUS.DONE, explanation: r.explanation });
    } else if (hit) {
      // The stored one is gone (a new analysed commit): back to Generate.
      cache.delete(path);
      set(initial(path));
    }
  }

  async function run(again) {
    const path = state.path;
    if (!path || state.status === EXPLAIN_STATUS.LOADING) return;
    const s = ++seq;
    const previous = state.explanation;
    set({ ...state, status: EXPLAIN_STATUS.LOADING, error: null });
    let r;
    try {
      r = await (again ? regenerate : generate)(path);
    } catch (err) {
      r = { ok: false, code: 'ipc-error', message: err?.message };
    }
    if (r?.ok && r.explanation) cache.set(path, r.explanation);
    if (s !== seq) return;
    if (r?.ok && r.explanation) set({ ...initial(path), status: EXPLAIN_STATUS.DONE, explanation: r.explanation });
    else set({ ...initial(path), status: EXPLAIN_STATUS.ERROR, explanation: previous, error: r ?? null });
  }

  return {
    get state() {
      return state;
    },
    select,
    explain: () => run(false),
    regenerate: () => run(true),
  };
}
