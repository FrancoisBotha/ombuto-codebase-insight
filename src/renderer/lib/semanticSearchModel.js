// View-model helpers for Settings → Analysis → Semantic search (epic 16
// FR-100) and the Indexing "Embed code" row (epic 16 §6, NFR-029). Pure
// functions only; the Settings section calls the data seam in
// data/insightData.js. The model download view reuses the Epic 10 model
// manager's helpers (lib/localAiModel.js), so sizes, progress and download
// errors read the same as under Local · Embedded.
import { formatModelSize, progressPercent } from './localAiModel.js';

/** The setting's name (mirrors SEMANTIC_SEARCH_LABEL in src/main/settings/settingsStore.js). */
export const SEMANTIC_SEARCH_LABEL = 'Semantic search';

/** The Ask retrieval modes (FR-102), in the order the select lists them. */
export const RETRIEVAL_MODE_OPTIONS = Object.freeze([
  Object.freeze({ value: 'lexical', label: 'Lexical', hint: 'Words and symbols only' }),
  Object.freeze({ value: 'semantic', label: 'Semantic', hint: 'Meaning only (vectors)' }),
  Object.freeze({ value: 'hybrid', label: 'Hybrid', hint: 'Both, fused' }),
]);

const MODE_VALUES = RETRIEVAL_MODE_OPTIONS.map((o) => o.value);
const isMode = (value) => MODE_VALUES.includes(value);

/** Shown for Semantic and Hybrid while main has not said whether they are available. */
export const MODES_UNKNOWN_REASON = 'Semantic search availability is not known yet.';

/**
 * The default-mode select's options from main's ASK_RETRIEVAL_MODES answer:
 * [{ value, label, hint, disabled, reason }]. An unavailable mode is disabled
 * and carries main's reason (the tooltip). Lexical is always available.
 */
export function retrievalModeOptions(retrievalModes) {
  const modes = retrievalModes?.modes;
  return RETRIEVAL_MODE_OPTIONS.map((o) => {
    if (o.value === 'lexical') return { ...o, disabled: false, reason: null };
    const m = modes?.[o.value];
    if (!m) return { ...o, disabled: true, reason: MODES_UNKNOWN_REASON };
    const available = m.available === true;
    const reason = available ? null : typeof m.reason === 'string' && m.reason ? m.reason : MODES_UNKNOWN_REASON;
    return { ...o, disabled: !available, reason };
  });
}

/** The mode the select shows: the saved default, else main's effective default, else Lexical. */
export function selectedRetrievalMode(retrievalModes) {
  if (isMode(retrievalModes?.savedDefaultMode)) return retrievalModes.savedDefaultMode;
  if (isMode(retrievalModes?.defaultMode)) return retrievalModes.defaultMode;
  return 'lexical';
}

const STATE_LABELS = Object.freeze({
  not_downloaded: 'Not downloaded',
  downloading: 'Downloading',
  ready: 'Downloaded',
  corrupt: 'Failed verification',
});

const CORRUPT_TEXT = 'The file failed verification. Download it again.';

/**
 * The embedding model row (FR-100): its download state, whether it can be
 * downloaded or cancelled, and the progress of a download this window follows
 * (`progress` = { receivedBytes, totalBytes } from MODEL_DOWNLOAD_EVENT).
 * Null without a model.
 */
export function embeddingModelView(model, progress = null, error = '') {
  if (!model || typeof model !== 'object') return null;
  const downloading = !!progress || model.state === 'downloading';
  const state = downloading ? 'downloading' : STATE_LABELS[model.state] ? model.state : 'not_downloaded';
  const received = progress ? progress.receivedBytes ?? 0 : model.downloadedBytes ?? 0;
  const total = progress?.totalBytes || model.sizeBytes || 0;
  return {
    id: model.id,
    name: model.name || model.id,
    size: formatModelSize(model.sizeBytes),
    licence: model.licence || '—',
    dimensions: Number.isFinite(model.dimensions) ? model.dimensions : null,
    state,
    stateLabel: STATE_LABELS[state],
    downloading,
    ready: state === 'ready',
    canDownload: state === 'not_downloaded' || state === 'corrupt',
    pct: progressPercent(received, total),
    progressText: `${formatModelSize(received)} of ${formatModelSize(total)}`,
    error: error || (state === 'corrupt' ? CORRUPT_TEXT : ''),
  };
}

// --- Indexing: the "Embed code" stage (src/worker/stages/embedCode.js) -------

export const EMBED_STAGE_ID = 'embed_code';

/** The stage's skip reasons (SEMANTIC_SEARCH_OFF_REASON, NO_EMBEDDING_MODEL_REASON in the worker). */
export const EMBED_SKIP_REASONS = Object.freeze(['Semantic search is off', 'Embedding model not downloaded']);

/**
 * Indexing row labels for the optional Embed code stage: { unitLabel, note },
 * or null for any other stage. While running the count is chunks embedded of
 * the total and the note the file being embedded; when skipped the note is
 * the skip reason.
 */
export function embedStageLabels(stage) {
  if (stage?.id !== EMBED_STAGE_ID) return null;
  const message = typeof stage.message === 'string' && stage.message ? stage.message : null;
  switch (stage.status) {
    case 'skipped':
      return { unitLabel: 'Skipped', note: message };
    case 'running':
      return { unitLabel: 'chunks', note: message };
    case 'done':
      return { unitLabel: 'chunks embedded', note: null };
    default:
      return { unitLabel: 'chunks', note: null };
  }
}
