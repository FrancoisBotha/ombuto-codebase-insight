// Pure view-model for the origin notes (epic 32 §3 "Origin note", §6,
// FR-189, PIPE-006). A stage switched off for this repo keeps its last
// results: commit-keyed ones are carried forward from an earlier commit,
// and history, blame and embeddings stay as they were. The screen showing
// such results gets one muted line saying where they come from. The input is
// the pipeline:origin answer (src/main/queries/originQueries.js), built from
// pipeline_run.stage_switches of the open commit's run. An old run's '{}' or
// a run where every switch ran gives no note, so a repo with every switch on
// looks exactly as before. No DOM, no IPC, no Vue.
import { SWITCH_STATE } from '../../shared/pipeline/stageSwitches.js';
import { formatAgo } from './commitHistoryModel.js';

/** The screens' note kinds, each tied to the switch(es) whose results it shows. */
export const ORIGIN_KINDS = Object.freeze(['dependencies', 'secrets', 'summaries', 'history', 'ownership', 'index']);

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isSha = (v) => typeof v === 'string' && /^[0-9a-f]{7,64}$/i.test(v);
const sameSha = (a, b) => typeof a === 'string' && typeof b === 'string' && (a.startsWith(b) || b.startsWith(a));

function entryOf(origin, id) {
  const e = origin.stageSwitches?.[id];
  return isPlainObject(e) ? e : null;
}

/** The origin commit of results copied here from an earlier commit, or null. */
function carriedFrom(origin, id) {
  const e = entryOf(origin, id);
  if (!e || e.state !== SWITCH_STATE.CARRIED || !isSha(e.fromCommit) || sameSha(e.fromCommit, origin.commitSha)) return null;
  return e.fromCommit;
}

/** The commit a switched-off stage's results stop at, when older than the open commit; or null. */
function offSince(origin, id) {
  const e = entryOf(origin, id);
  if (!e || e.state !== SWITCH_STATE.OFF || !isSha(e.fromCommit) || sameSha(e.fromCommit, origin.commitSha)) return null;
  return e.fromCommit;
}

function fromLine(label, sha, origin, now) {
  const at = origin.commits?.[sha];
  const ago = Number.isFinite(at) ? formatAgo(at, Math.floor(now / 1000)) : '';
  return `${label} from ${sha.slice(0, 7)}${ago ? ` · ${ago}` : ''}`;
}

const CARRIED = Object.freeze({
  dependencies: { id: 'dependencies', label: 'Dependencies', stage: 'Dependencies' },
  secrets: { id: 'secret_scan', label: 'Secret findings', stage: 'Secret scan' },
  summaries: { id: 'ai_enrichment', label: 'Summaries', stage: 'AI enrichment' },
});

/**
 * The origin note for one screen, or null when its results are from the
 * open commit (or the stage never produced any).
 *
 * @param {string} kind  one of ORIGIN_KINDS
 * @param {{commitSha?: string, stageSwitches?: object, commits?: Record<string, number>,
 *          embedCoverage?: {covered: number, total: number}|null}|null} origin  the pipeline:origin answer
 * @param {{now?: number}} [options]  now in ms
 * @returns {{text: string, tip: string} | null}
 */
export function originNote(kind, origin, { now = Date.now() } = {}) {
  if (!isPlainObject(origin) || !isPlainObject(origin.stageSwitches)) return null;

  const carried = CARRIED[kind];
  if (carried) {
    const sha = carriedFrom(origin, carried.id);
    if (!sha) return null;
    return {
      text: fromLine(carried.label, sha, origin, now),
      tip: `${carried.stage} is off for this repo, so these results were carried forward unchanged from commit ${sha.slice(0, 7)}. Turn it on in Analysis Pipeline and re-run to refresh them.`,
    };
  }

  if (kind === 'history' || kind === 'ownership') {
    const sha = (kind === 'ownership' ? offSince(origin, 'extract_blame') : null) ?? offSince(origin, 'extract_history');
    if (!sha) return null;
    const what = kind === 'ownership' ? 'Extract blame is' : 'Extract history is';
    return {
      text: `History up to ${sha.slice(0, 7)}`,
      tip: `${what} off for this repo, so commits after ${sha.slice(0, 7)} are not counted. Turn it on in Analysis Pipeline and re-run to catch up.`,
    };
  }

  if (kind === 'index') {
    const e = entryOf(origin, 'embed_code');
    const cov = origin.embedCoverage;
    if (!e || e.state !== SWITCH_STATE.OFF || !isPlainObject(cov)) return null;
    const { covered, total } = cov;
    if (!Number.isFinite(covered) || !Number.isFinite(total) || total <= 0 || covered <= 0 || covered >= total) return null;
    const pct = Math.floor((covered * 100) / total);
    return {
      text: `Index covers ${pct}% of files`,
      tip: `Embed code is off for this repo, so ${total - covered} of ${total} files are not in the semantic index yet. Turn it on in Analysis Pipeline and re-run to catch up.`,
    };
  }

  return null;
}
