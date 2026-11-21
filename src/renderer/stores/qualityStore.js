// Kept Code Quality results (CQPERF-003, epic 24 FR-158). The last stats and
// every tab's rows, each tagged with the key they were fetched for: the repo
// id, its head SHA and the id of the analysis run that finished. The key
// changes whenever the numbers could (a run finishing, a re-analysis, the
// exclusions rebuild of EXCL-003, which is a new run), so coming back to Code
// Quality with the same key draws the kept results at once and fetches
// nothing. With a new key for the same repo the kept figures stay on screen
// (QualityView shows "Updating…") until fresh ones replace them, slot by slot.
// Another repo never sees them: begin() and clear() drop everything, and the
// repo store clears this store wherever it resets on a repo close or switch.
import { defineStore } from 'pinia';
import { ref, shallowReactive } from 'vue';

/** Tab keys of the Code Quality screen, in background loading order. */
export const QUALITY_TAB_KEYS = ['dup', 'dead', 'types', 'docs', 'tests'];

/**
 * The id of the analysis run that finished for the open repo: the run model's
 * when it is done, otherwise the repo info's last run when that one is done.
 * null while a run is in progress or failed (the numbers may be changing).
 * @param {{ run?: object, info?: object }} repoStore
 */
export function finishedRunId(repoStore) {
  const run = repoStore?.run;
  if (run?.status === 'done' && run.runId != null) return run.runId;
  if (run?.status === 'running') return null;
  const last = repoStore?.info?.lastRun;
  return last?.status === 'done' && last.runId != null ? last.runId : null;
}

/**
 * The kept-results key: repo id + head SHA + id of the finishing run.
 * @param {{ repo?: object, run?: object, info?: object }} repoStore
 */
export function qualityKey(repoStore) {
  const r = repoStore?.repo;
  return [r?.repoId ?? '', r?.headSha ?? '', finishedRunId(repoStore) ?? ''].join('|');
}

const emptyTabs = () => Object.fromEntries(QUALITY_TAB_KEYS.map((k) => [k, null]));

export const useQualityStore = defineStore('quality', () => {
  /** Repo id the kept results belong to (undefined when empty). */
  const repoId = ref(undefined);
  /** The key now wanted; writes for any other key are discarded. */
  const want = ref(null);
  /** { key, data } of quality:stats, or null. */
  const stats = ref(null);
  /** Tab key → { key, status: 'loading' | 'loaded' | 'error', data } or null. */
  const tabs = shallowReactive(emptyTabs());
  /** `${key}|${tab}` → in-flight promise, so a revisit never issues a query twice. */
  const inflight = new Map();

  function clear() {
    repoId.value = undefined;
    want.value = null;
    stats.value = null;
    Object.assign(tabs, emptyTabs());
    inflight.clear();
  }

  /** Start wanting `key` for `repo`. A different repo drops everything kept. */
  function begin(key, repo) {
    if (repo !== repoId.value) {
      clear();
      repoId.value = repo;
    }
    want.value = key;
  }

  /** Keep the stats fetched for `key`; false (discarded) when `key` is stale. */
  function putStats(key, data) {
    if (key !== want.value) return false;
    stats.value = { key, data };
    return true;
  }

  /** Keep tab `k`'s slot fetched for `key`; false (discarded) when `key` is stale. */
  function putTab(key, k, slot) {
    if (key !== want.value) return false;
    tabs[k] = { key, ...slot };
    return true;
  }

  /** Tabs whose kept rows belong to another key (being refreshed). */
  function staleTabs(key) {
    return QUALITY_TAB_KEYS.filter((k) => tabs[k]?.data && tabs[k].key !== key);
  }

  return { repoId, want, stats, tabs, inflight, clear, begin, putStats, putTab, staleTabs };
});
