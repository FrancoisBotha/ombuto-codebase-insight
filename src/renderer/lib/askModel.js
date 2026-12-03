// View-model helpers for Ask the Codebase (epic 10 FR-064, FR-065, FR-066).
// Pure functions only; stores/askStore.js and views/AskView.vue use them.
import { localBadge } from './localAiModel.js';
import { aiProviderLabel } from './explainModel.js';

/** Empty-state starter questions. Repo-neutral: they work on any codebase. */
export const ASK_STARTERS = Object.freeze([
  'Where is the entry point of this application?',
  'How is configuration loaded?',
  'Where are errors handled?',
  'Which modules talk to the database?',
  'Where are environment variables read?',
  'Give me an onboarding tour of the main modules',
]);

/** The default and the low-memory registry models (resources/models/registry.json). */
export const DEFAULT_MODEL_ID = 'qwen2.5-coder-3b-instruct-q4_k_m';
export const SMALL_MODEL_ID = 'qwen2.5-coder-1.5b-instruct-q4_k_m';
const FALLBACK_MODELS = Object.freeze({
  [DEFAULT_MODEL_ID]: { id: DEFAULT_MODEL_ID, name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2104932800 },
  [SMALL_MODEL_ID]: { id: SMALL_MODEL_ID, name: 'Qwen2.5-Coder 1.5B Instruct (Q4_K_M)', sizeBytes: 1117320768 },
});

// Thinking steps: the Ask graph's node events (src/main/ai/askNodes/context.js NODE_STEPS).
const STEP_LABELS = Object.freeze({
  retrieving: 'Searching the code index',
  prompting: 'Building the prompt from the matching snippets',
  loading: 'Loading model',
  generating: 'Writing answer',
  validating: 'Checking citations against the indexed lines',
  retrying: 'No citation checked out — asking again with a correction',
  storing: 'Saving the answer',
  // Investigate with tools (epic 36 TOOLS-008): the Investigate graph's node steps.
  checking: 'Checking the question',
  calling_tools: 'Running the tools',
  limit_reached: 'Limit reached: answering with what it has',
});

const FALLBACK_NOTICE = "Semantic search isn't available. Searching by words (Lexical) instead.";

/**
 * The thinking-step label for a graph node step; unknown steps show as they are.
 * The semantic steps (epic 16 FR-102, FR-103) read the node event: 'searched_by_meaning'
 * shows its match count, 'lexical_fallback' the reason main gives (event.label).
 */
export function stepLabel(step, event = {}) {
  if (step === 'searched_by_meaning') {
    return Number.isFinite(event?.matches) ? `Searched by meaning: ${event.matches} matches` : event?.label || 'Searched by meaning';
  }
  if (step === 'lexical_fallback') return event?.label || FALLBACK_NOTICE;
  return STEP_LABELS[step] ?? String(step ?? '');
}

// --- retrieval modes (epic 16 FR-103, FR-104) ------------------------------------

export const RETRIEVAL_MODES = Object.freeze(['lexical', 'semantic', 'hybrid']);
const MODE_LABELS = Object.freeze({ lexical: 'Lexical', semantic: 'Semantic', hybrid: 'Hybrid' });
const MODES_UNKNOWN = 'Semantic search isn’t available right now.';

/** "Lexical" | "Semantic" | "Hybrid"; a missing or unknown mode (answers from before epic 16) reads Lexical. */
export const modeLabel = (mode) => MODE_LABELS[mode] ?? MODE_LABELS.lexical;

/** Whether a mode can be chosen, with the reason when it can't (ASK_RETRIEVAL_MODES; Lexical always can). */
function modeAvailability(info, mode) {
  if (mode === 'lexical') return { available: true, reason: null };
  const m = info?.modes?.[mode];
  if (!m) return { available: false, reason: MODES_UNKNOWN };
  return { available: m.available === true, reason: m.available === true ? null : m.reason || MODES_UNKNOWN };
}

/** The mode control's three segments: { mode, label, on, disabled, tip }. */
export function modeOptions(info, selected) {
  return RETRIEVAL_MODES.map((mode) => {
    const a = modeAvailability(info, mode);
    return { mode, label: modeLabel(mode), on: mode === selected, disabled: !a.available, tip: a.reason ?? `Retrieve by ${mode === 'lexical' ? 'words and symbols' : mode === 'semantic' ? 'meaning' : 'words and meaning, fused'}` };
  });
}

/** The modes an answer can be asked again with: the available ones other than its own. */
export function askAgainModes(info, current) {
  const own = RETRIEVAL_MODES.includes(current) ? current : 'lexical';
  return RETRIEVAL_MODES.filter((mode) => mode !== own && modeAvailability(info, mode).available).map((mode) => ({ mode, label: modeLabel(mode) }));
}

/** The effective mode for the control: the user's override when still available, else the effective default. */
export function effectiveMode(info, override) {
  if (override && modeAvailability(info, override).available) return override;
  const d = info?.defaultMode;
  return RETRIEVAL_MODES.includes(d) && modeAvailability(info, d).available ? d : 'lexical';
}

/** True for a snippet or citation that came from the semantic leg (leg 'semantic' or 'lexical+semantic'). */
export function isSemanticLeg(item) {
  if (Array.isArray(item?.legs) && item.legs.includes('semantic')) return true;
  return typeof item?.leg === 'string' && item.leg.split('+').includes('semantic');
}

/** The marker on snippets and citations found by the semantic leg (epic 16 §6). */
export const SEMANTIC_MARKER = Object.freeze({ icon: 'mdi-vector-link', tip: 'Found by meaning' });

/** A retrieved snippet row under an answer: "payments.js:3–6", with its leg. */
export function snippetRow(s, i = 0) {
  const range = rangeText(s?.startLine, s?.endLine);
  return {
    key: `${i}:${s?.path}:${s?.startLine}-${s?.endLine}`,
    label: `${basename(s?.path)}:${range}`,
    tip: `${s?.path} lines ${range}`,
    semantic: isSemanticLeg(s),
    path: s?.path ?? '',
    startLine: s?.startLine ?? 0,
    endLine: s?.endLine ?? 0,
  };
}

const basename = (p) => String(p ?? '').split('/').pop();
const rangeText = (a, b) => (a === b ? String(a) : `${a}–${b}`);

/** A citation chip: "session.js:14–23"; invalid ones say "lines not found". */
export function citationChip(c) {
  const valid = c?.isValid === true;
  const range = rangeText(c?.startLine, c?.endLine);
  return {
    key: `${c?.ordinal ?? ''}:${c?.path}:${c?.startLine}-${c?.endLine}`,
    label: `${basename(c?.path)}:${range}`,
    tip: valid ? `${c.path} lines ${range}` : 'lines not found',
    valid,
    // Found by the semantic leg (epic 16 FR-103): the chip shows SEMANTIC_MARKER.
    semantic: isSemanticLeg(c),
    path: c?.path ?? '',
    startLine: c?.startLine ?? 0,
    endLine: c?.endLine ?? 0,
  };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * "Grounded in N files · M lines read". A fresh answer carries the retrieval's
 * filesRead / linesRead; a stored one (history) counts its valid citations.
 */
export function groundingFooter({ filesRead, linesRead, citations } = {}) {
  let files = filesRead;
  let lines = linesRead;
  if (!Number.isFinite(files) || !Number.isFinite(lines)) {
    const valid = (citations ?? []).filter((c) => c?.isValid);
    files = new Set(valid.map((c) => c.path)).size;
    lines = valid.reduce((n, c) => n + Math.max(0, c.endLine - c.startLine + 1), 0);
  }
  return `Grounded in ${plural(files, 'file', 'files')} · ${plural(lines, 'line', 'lines')} read`;
}

const OOM_RE = /out of memory|not enough memory|failed to allocate|insufficient memory/i;
const LOAD_CODES = new Set(['load_failed', 'host_start_failed']);
const OLLAMA_CODES = new Set(['not_reachable']);
/** ProviderError codes from the guarded send path (src/main/ai/guard/guardedSend.js). */
const GUARD_BLOCK_CODES = new Set(['guard_blocked', 'guard_failed_closed']);

/**
 * The screen's error state for an Ask failure:
 * 'no_model' | 'load_failed' | 'oom' | 'ollama' | 'blocked' | 'generic'.
 * 'blocked': the outbound guard refused the request (epic 11 FR-072) or could
 * not check it; nothing was sent and the message is the reason.
 */
export function askErrorKind(error) {
  const code = error?.code;
  if (!code) return 'generic';
  if (GUARD_BLOCK_CODES.has(code)) return 'blocked';
  if (code === 'model_not_downloaded') return 'no_model';
  if (code === 'oom' || OOM_RE.test(error?.message ?? '')) return 'oom';
  if (LOAD_CODES.has(code)) return 'load_failed';
  if (OLLAMA_CODES.has(code)) return 'ollama';
  if (error?.provider === 'ollama' && (code === 'http_error' || code === 'bad_response')) return 'ollama';
  return 'generic';
}

/**
 * The title and hint over a guard error's reason (the message): guard_blocked is a
 * block by the guard's findings; guard_failed_closed (epic 13 FR-086) means the
 * Local-LLM check is on but could not run, so the request was blocked.
 */
export function guardBlockCopy(code) {
  if (code === 'guard_failed_closed') {
    return {
      title: 'Blocked: the local-LLM guard check couldn’t run.',
      hint: 'Nothing was sent. Make the local model available, or turn off the Local-LLM check in Settings → Outbound Guard, then ask again.',
    };
  }
  return { title: 'Blocked by the outbound guard.', hint: 'Nothing was sent. Change the guard settings or the question, then ask again.' };
}

/** "Qwen2.5-Coder 3B Instruct (Q4_K_M)" → "Qwen2.5-Coder 3B". */
export const shortModelName = (name) => String(name ?? '').replace(/\s+Instruct\b.*$/i, '').trim();

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** "≈2 GB" (rounded GiB), or "≈410 MB" under 1 GB. */
export function approxSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return bytes >= 0.95 * GIB ? `≈${Math.round(bytes / GIB)} GB` : `≈${Math.round(bytes / MIB)} MB`;
}

/** A registry model, falling back to the built-in names of the default and small models. */
export function findModel(models, id) {
  return models?.models?.find((m) => m.id === id) ?? FALLBACK_MODELS[id] ?? null;
}

/** The registry's default model (Qwen2.5-Coder 3B). */
export const defaultModel = (models) =>
  models?.models?.find((m) => m.default) ?? findModel(models, DEFAULT_MODEL_ID);

/** "Download Qwen2.5-Coder 3B (≈2 GB)". */
export function downloadLabel(model) {
  const m = model ?? FALLBACK_MODELS[DEFAULT_MODEL_ID];
  const size = approxSize(m.sizeBytes);
  return `Download ${shortModelName(m.name)}${size ? ` (${size})` : ''}`;
}

/**
 * Header model pill: "<model> · Local · Embedded", "<model> · Local · Ollama",
 * or for an external provider its badge ("Local CLI · Codex", "<model> · OpenRouter").
 */
export function modelPill({ settings, models } = {}) {
  if (externalProvider(settings)) {
    const badge = settings.badge || (settings.activeProvider === 'ollama' ? 'Remote · Ollama' : 'External provider');
    const model = externalModel(settings);
    return model ? `${model} · ${badge}` : badge;
  }
  const provider = settings?.activeProvider === 'ollama' ? 'ollama' : 'embedded';
  const badge = localBadge(provider);
  if (!settings && !models) return badge;
  if (provider === 'ollama') return `${settings?.ollama?.model || 'No model'} · ${badge}`;
  const active = findModel(models, models?.activeModelId) ?? models?.models?.find((m) => m.active);
  return active ? `${shortModelName(active.name)} · ${badge}` : badge;
}

/**
 * True when Ask's requests leave this machine: OpenRouter, the Direct API, a
 * Local CLI, or Ollama on a non-loopback endpoint (main's provider settings).
 */
export function externalProvider(settings) {
  const id = settings?.activeProvider;
  if (!id || id === 'embedded') return false;
  return id === 'ollama' ? settings.ollama?.remote === true : true;
}

/** The external provider's model name; null for a Local CLI, which picks its own. */
function externalModel(settings) {
  const id = settings.activeProvider;
  if (id === 'ollama') return settings.ollama?.model || null;
  if (id === 'openrouter') return settings.openRouter?.model || null;
  if (id === 'direct') return settings.direct?.model || null;
  return null;
}

/** True when the embedded provider is active and its model is not on disk yet. */
export function needsModelDownload({ settings, models } = {}) {
  if (!models || (settings?.activeProvider && settings.activeProvider !== 'embedded')) return false;
  const active = models.models?.find((m) => m.id === models.activeModelId) ?? models.models?.find((m) => m.active);
  return Boolean(active) && active.state !== 'ready';
}

let seq = 0;
const nextId = () => `m${++seq}`;

/** A user message. */
export const userMessage = (text, scope) => ({ kind: 'user', id: nextId(), text, scope: scope ?? null });

/** An AI answer message (streaming, done, cancelled). */
export const answerMessage = (over = {}) => ({
  kind: 'ai', id: nextId(), status: 'streaming', question: '', text: '', steps: [], citations: [], attempt: 1,
  filesRead: null, linesRead: null, provider: null, model: null, guardLogId: null, fromHistory: false,
  // Epic 16: the retrieval mode used, the retrieved snippets (fresh answers), the lexical-fallback
  // notice (FR-102) and, for "Ask again with…" (FR-104), the message id of the answer it re-runs.
  retrievalMode: 'lexical', snippets: [], fallback: null, againOf: null,
  // Epic 36 (TOOLS-008): 'investigate' answers carry their tool steps and [step:N] citations.
  mode: 'ask', toolSteps: [], stepCitations: [], turn: 1, ...over,
});

/** The AI eyebrow's provider and model: "On-device" · "Qwen2.5-Coder 3B" (the model id when the registry doesn't know it). */
export function answerSource(answer, models) {
  const id = answer?.model ?? '';
  const known = id ? models?.models?.find((m) => m.id === id) ?? FALLBACK_MODELS[id] : null;
  return {
    provider: answer?.provider ? aiProviderLabel(answer.provider) : '',
    model: known ? shortModelName(known.name) : id,
  };
}

/** An error message for one of the screen's error states. */
export const errorMessage = (error, question, scope) => ({
  kind: 'error', id: nextId(), code: error?.code ?? 'ask_failed', errorKind: askErrorKind(error),
  message: error?.message ?? 'Ask failed.', question: question ?? '', scope: scope ?? null,
});

/** FR-064: stored answers (newest first) as a chronological conversation. */
export function historyToMessages(history) {
  if (!Array.isArray(history)) return [];
  return [...history].reverse().flatMap((a) => [
    userMessage(a.question),
    answerMessage({
      status: 'done', question: a.question ?? '', text: a.answerMd ?? '', citations: a.citations ?? [], provider: a.provider, model: a.model,
      answerId: a.id, guardLogId: a.guardLogId ?? null, fromHistory: true,
      retrievalMode: RETRIEVAL_MODES.includes(a.retrievalMode) ? a.retrievalMode : 'lexical',
      mode: a.mode === 'investigate' ? 'investigate' : 'ask', toolSteps: Array.isArray(a.steps) ? a.steps : [],
    }),
  ]);
}

/** Follow-up chips from the last answer's first valid citation, or generic ones. */
export function followUps(answer) {
  const cited = answer?.citations?.find((c) => c?.isValid)?.path;
  if (cited) {
    const name = basename(cited);
    return [`Explain ${name} in more detail`, `What calls into ${name}?`, `Are there tests covering ${name}?`];
  }
  return ['Can you go into more detail?', 'Which files should I read first?', 'What are the risky parts of this code?'];
}

/** FR-066: the question pre-filled by Ask About File, Hotspots → Ask and ⌘J. */
export const fileQuestion = (path) => `What does ${path} do, and how is it used?`;
