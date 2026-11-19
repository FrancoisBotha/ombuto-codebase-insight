// AI explanation blocks (epic 12 FR-077, FR-078, FR-081, NFR-021): the model
// behind the commit "What changed" block in the Commit History inspector and
// the Overview "Recent Activity · Last 14 Days" summary.
// States follow the prototype: idle (nothing cached; a Generate action),
// loading, result (the AI text, labelled with provider · model · commit ·
// date, and Regenerate), and error (guard block, cancel or provider failure,
// shown inline; any earlier result stays visible).
// load() reads the cache only (no AI request); run() generates from idle and
// regenerates (replacing the cached one) from a result. Answers for a target
// the user has since left are dropped.
import { reactive } from 'vue';

export const AI_PHASE = Object.freeze({ IDLE: 'idle', LOADING: 'loading', RESULT: 'result', ERROR: 'error' });

const DASH = '—';
const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : DASH);

/** The date an explanation was written (created_at, seconds), e.g. "9 Oct 2025". */
function formatDate(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return DASH;
  return new Date(seconds * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** NFR-021 / FR-081: provider, model, analysed commit and date of an explanation, or null. */
export function aiMeta(explanation) {
  if (!explanation) return null;
  const provider = text(explanation.provider);
  const model = text(explanation.model);
  const commit = typeof explanation.commitSha === 'string' && explanation.commitSha ? explanation.commitSha.slice(0, 7) : DASH;
  const date = formatDate(explanation.createdAt);
  return { provider, model, commit, date, text: `${provider} · ${model} · commit ${commit} · ${date}` };
}

const BLOCKED = new Set(['guard_blocked', 'guard_failed_closed']);
const UNAVAILABLE = new Set(['no-bridge', 'ipc-error']);

/** An inline error for a failed generation ({ ok: false, code, message }), or null. */
export function aiErrorView(failure) {
  if (!failure) return null;
  const code = typeof failure.code === 'string' ? failure.code : 'provider_failed';
  const given = typeof failure.message === 'string' ? failure.message.trim() : '';
  if (code === 'guard_failed_closed') {
    // FR-086: the Local-LLM check is on but could not run; the message is main's reason.
    return { code, kind: 'blocked', title: 'Blocked: the local-LLM guard check couldn’t run', message: given || 'The request was not sent.' };
  }
  if (BLOCKED.has(code)) {
    return { code, kind: 'blocked', title: 'Blocked by the outbound guard', message: given || 'The request was not sent.' };
  }
  if (code === 'cancelled') return { code, kind: 'cancelled', title: 'Cancelled', message: given || 'Nothing was sent.' };
  if (UNAVAILABLE.has(code)) {
    return { code, kind: 'failed', title: 'AI unavailable', message: 'AI explanations are not available in this window.' };
  }
  return { code, kind: 'failed', title: 'Generation failed', message: given || 'The AI provider did not return an answer.' };
}

/** FR-078: file chips for the analysed paths an explanation names ({ path, name, dir }). */
export function fileChips(explanation) {
  const files = Array.isArray(explanation?.files) ? explanation.files : [];
  const seen = new Set();
  const out = [];
  for (const p of files) {
    if (typeof p !== 'string' || p === '' || seen.has(p)) continue;
    seen.add(p);
    const i = p.lastIndexOf('/');
    out.push({ path: p, name: i < 0 ? p : p.slice(i + 1), dir: i < 0 ? '' : p.slice(0, i) });
  }
  return out;
}

/** The block's view: phase, action label, AI text, meta label, file chips and inline error. */
export function aiBlockView(state) {
  const phase = state?.phase ?? AI_PHASE.IDLE;
  const explanation = state?.explanation ?? null;
  const hasTarget = state?.target !== null && state?.target !== undefined && state?.target !== '';
  let action = 'Generate';
  if (explanation) action = 'Regenerate';
  else if (phase === AI_PHASE.ERROR) action = 'Try again';
  return {
    phase,
    label: 'AI',
    action,
    canGenerate: hasTarget && phase !== AI_PHASE.LOADING,
    body: explanation?.bodyMd ?? '',
    meta: aiMeta(explanation),
    files: fileChips(explanation),
    error: phase === AI_PHASE.ERROR ? aiErrorView(state?.error) : null,
  };
}

const failureOf = (err) => ({ ok: false, code: 'provider_failed', message: err instanceof Error ? err.message : String(err ?? '') });

/**
 * One AI block's state for `kind` ('commit' | 'activity' | 'hotspot').
 * `fetch(kind, target)` reads the cache, `generate(kind, target)` returns the
 * cached one or a new one, `regenerate(kind, target)` always makes a new one;
 * each resolves to { ok: true, explanation } or { ok: false, code, message }.
 */
export function createExplanationController({ kind, fetch, generate, regenerate }) {
  const state = reactive({ target: null, phase: AI_PHASE.IDLE, explanation: null, error: null });
  let seq = 0;

  async function call(fn, target) {
    try {
      return await fn(kind, target);
    } catch (err) {
      return failureOf(err);
    }
  }

  /** Shows the cached explanation for `target` (no AI request), else idle. */
  async function load(target) {
    const s = ++seq;
    state.target = target ?? null;
    state.phase = AI_PHASE.IDLE;
    state.explanation = null;
    state.error = null;
    if (state.target === null || state.target === '') return;
    const res = await call(fetch, state.target);
    if (s !== seq) return;
    if (res?.ok && res.explanation) {
      state.explanation = res.explanation;
      state.phase = AI_PHASE.RESULT;
    }
  }

  /** Generate (idle / error without a result) or Regenerate (with a result). */
  async function run() {
    if (!aiBlockView(state).canGenerate) return;
    const s = ++seq;
    const target = state.target;
    const fn = state.explanation ? regenerate : generate;
    state.phase = AI_PHASE.LOADING;
    state.error = null;
    const res = await call(fn, target);
    if (s !== seq) return;
    if (res?.ok && res.explanation) {
      state.explanation = res.explanation;
      state.phase = AI_PHASE.RESULT;
    } else {
      state.error = res?.ok ? { ok: false, code: 'empty_answer', message: '' } : res;
      state.phase = AI_PHASE.ERROR;
    }
  }

  return { state, load, run, view: () => aiBlockView(state) };
}
