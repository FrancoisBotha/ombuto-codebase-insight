// Pure view-model for module summaries (epic 12 FR-079, FR-080, §10): the
// Settings → Analysis count / time / cost estimate shown before the first
// enabled run, the AI block shown in the Architecture inspector and the Files
// Summary tab, and the Indexing row labels of the optional AI enrichment
// stage. No DOM, no IPC, no Vue (tests/unit/renderer/moduleSummaryModel.test.js).
import { shortSha, toMillis } from './indexingModel.js';

/** The Settings → Analysis switch, as the epic names it. */
export const SUMMARIES_SETTING_LABEL = 'Module summaries (LLM)';

/** The AI block heading. */
export const SUMMARY_BLOCK_LABEL = 'Module summary · AI';

// Rough throughput used only for the estimate (tokens per second). A local
// model on a laptop reads prompts at a few hundred tokens/s and writes ~10–20;
// a hosted model is much faster but has per-request latency.
const LOCAL = Object.freeze({ promptTps: 150, outputTps: 12, latencyS: 0 });
const REMOTE = Object.freeze({ promptTps: 3000, outputTps: 60, latencyS: 1 });
// Rough list price of a mid-size hosted model, US$ per million tokens.
const REMOTE_PRICE = Object.freeze({ inputPerM: 3, outputPerM: 15 });

const num = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const plural = (n, one, many) => (n === 1 ? one : many);

/** Seconds → "under a minute" | "about 3 min" | "about 2 h 10 min". */
export function formatDuration(seconds) {
  const s = num(seconds);
  if (s < 60) return 'under a minute';
  if (s < 3600) return `about ${Math.round(s / 60)} min`;
  let h = Math.floor(s / 3600);
  let m = Math.round((s % 3600) / 60);
  if (m === 60) { h += 1; m = 0; }
  return m ? `about ${h} h ${m} min` : `about ${h} h`;
}

function formatCost(usd) {
  if (usd < 0.01) return 'under $0.01';
  return `about $${usd < 10 ? usd.toFixed(2) : Math.round(usd).toLocaleString('en-US')}`;
}

/**
 * The estimate shown under the "Module summaries (LLM)" switch (epic 12 §10):
 * how many modules a run would summarise for the open commit (those without a
 * stored summary), a rough time, and for a remote provider a rough cost and a
 * note that prompts leave the machine.
 *
 * @param {{ modules?: number, cached?: number, toSummarise?: number,
 *           estimatedPromptTokens?: number, estimatedOutputTokens?: number }|null} estimate  MODULE_SUMMARY_ESTIMATE
 * @param {{ remote?: boolean, providerLabel?: string }} [provider]
 */
export function summaryEstimateView(estimate, { remote = false, providerLabel = '' } = {}) {
  const modules = num(estimate?.modules);
  const count = num(estimate?.toSummarise);
  const promptTokens = num(estimate?.estimatedPromptTokens);
  const outputTokens = num(estimate?.estimatedOutputTokens);
  const base = { show: true, count, modules, remote: remote === true, seconds: 0, timeText: null, costText: null, tokensText: null, remoteNote: null };
  if (modules === 0) {
    return { ...base, countText: 'The number of modules to summarise appears after the first analysis.' };
  }
  if (count === 0) {
    return { ...base, countText: `All ${modules.toLocaleString('en-US')} ${plural(modules, 'module', 'modules')} already have a summary for this commit.` };
  }
  const rate = remote ? REMOTE : LOCAL;
  const seconds = promptTokens / rate.promptTps + outputTokens / rate.outputTps + count * rate.latencyS;
  const usd = (promptTokens * REMOTE_PRICE.inputPerM + outputTokens * REMOTE_PRICE.outputPerM) / 1e6;
  const who = providerLabel || 'the active provider';
  return {
    ...base,
    seconds,
    countText: `${count.toLocaleString('en-US')} ${plural(count, 'module', 'modules')} to summarise`,
    timeText: formatDuration(seconds),
    tokensText: `~${promptTokens.toLocaleString('en-US')} prompt + ~${outputTokens.toLocaleString('en-US')} output tokens`,
    costText: remote ? `${formatCost(usd)} at typical hosted-model prices` : 'no cost (runs on this machine)',
    remoteNote: remote
      ? `${who} is a remote provider: each module's prompt is sent through the outbound guard, and the run costs money and time.`
      : null,
  };
}

/** Seconds-since-epoch → "YYYY-MM-DD" (UTC); '' when absent. */
function isoDate(value) {
  const ms = toMillis(value);
  return ms === null ? '' : new Date(ms).toISOString().slice(0, 10);
}

/**
 * The module summary AI block (FR-080, FR-081, NFR-021): the stored summary
 * with provider, model, commit and date and a Regenerate action, or an empty
 * block with a Generate action.
 *
 * @param {{ ok: boolean, summary?: object|null }|null} answer  fetchModuleSummary / regenerateModuleSummary
 * @param {{ modulePath: string|null, loading?: boolean, busy?: boolean, error?: { message?: string }|null }} opts
 */
export function moduleSummaryBlock(answer, { modulePath = null, loading = false, busy = false, error = null } = {}) {
  const base = { label: SUMMARY_BLOCK_LABEL, modulePath, busy: busy === true, error: error?.message || null, provider: '', model: '', commit: '', date: '', meta: '' };
  if (!modulePath) {
    return { ...base, state: 'none', text: 'This file is not part of an analysed module yet, so it has no module summary.', action: null };
  }
  if (loading) return { ...base, state: 'loading', text: 'Loading summary…', action: null };
  const s = answer?.ok === true ? answer.summary : null;
  const mine = s && typeof s.summaryMd === 'string' && (s.modulePath === undefined || s.modulePath === modulePath);
  if (mine) {
    const commit = shortSha(s.commitSha);
    const date = isoDate(s.createdAt);
    return {
      ...base,
      state: 'summary',
      text: s.summaryMd,
      provider: s.provider || '',
      model: s.model || '',
      commit,
      date,
      meta: [s.provider, s.model, commit, date].filter(Boolean).join(' · '),
      action: { kind: 'regenerate', label: busy ? 'Regenerating…' : 'Regenerate', icon: 'refresh' },
    };
  }
  return {
    ...base,
    state: 'empty',
    text: `No summary for ${modulePath} yet. Generate one with the active LLM provider, or turn on ${SUMMARIES_SETTING_LABEL} in Settings → Analysis to write them while indexing.`,
    action: { kind: 'generate', label: busy ? 'Generating…' : 'Generate', icon: 'creation' },
  };
}

const AI_STAGE = 'ai_enrichment';
// The option is per repository (epic 33, REPSET-005): the Analysis Pipeline
// reads "Off in Repository Settings". The worker's skip reason still says
// "off in Settings", which the regex below matches.
const OFF = 'Off in Repository Settings';

/**
 * Indexing row labels for the optional AI enrichment stage: { unitLabel, note },
 * or null for any other stage. `enabled` is the "Module summaries (LLM)"
 * setting (null when unknown).
 */
export function aiStageLabels(stage, { enabled = null } = {}) {
  if (stage?.id !== AI_STAGE) return null;
  const message = typeof stage.message === 'string' && stage.message ? stage.message : null;
  switch (stage.status) {
    case 'skipped':
      return { unitLabel: message && /off in settings/i.test(message) ? OFF : 'Skipped', note: message };
    case 'pending':
      return { unitLabel: enabled === false ? OFF : 'modules', note: null };
    case 'running':
      return { unitLabel: 'modules', note: message };
    case 'done':
      return { unitLabel: 'summaries written', note: null };
    default:
      return { unitLabel: 'modules', note: null };
  }
}
