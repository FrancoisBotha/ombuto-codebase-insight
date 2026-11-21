// The Code Map run state (epic 26 CMAP-004, FR-161, FR-163, FR-166). App-wide,
// so a run keeps its progress while the user is on other screens and the
// title-bar badge can show "Guard bypassed · Code Map" while it runs. main
// keeps the run (CODEMAP_STATUS answers the same after a reload); this store
// mirrors it from CODEMAP_EVENT and re-reads the latest map and its staleness
// when a run ends.
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import {
  fetchCodemapPreflight,
  startCodemapRun,
  cancelCodemapRun,
  fetchCodemapStatus,
  fetchLatestCodemap,
  fetchCodemapStale,
  onCodemapEvent,
} from '../data/insightData.js';
import { isRunActive, isRunReading, defaultCliId } from '../lib/codemapModel.js';

const ENDED = new Set(['done', 'failed', 'cancelled', 'timeout']);
const isRun = (r) => r !== null && typeof r === 'object' && typeof r.state === 'string';

export const useCodemapStore = defineStore('codemap', () => {
  /** The current or last run (CODEMAP_STATUS run shape), or null. */
  const run = ref(null);
  /** CODEMAP_PREFLIGHT, re-read when the screen opens and before every run. */
  const preflight = ref(null);
  /** CODEMAP_LATEST: { map, failed }, or null before it answers. */
  const latest = ref(null);
  /** CODEMAP_STALE, or null. */
  const stale = ref(null);
  /** The picked CLI id. */
  const cli = ref(null);
  /** A CODEMAP_START failure ({ code, message }), cleared by the next run. */
  const startError = ref(null);
  const loading = ref(false);

  /** The CLI runs or its output is validated. */
  const running = computed(() => isRunActive(run.value));
  /** The CLI itself runs: the outbound guard is bypassed. */
  const reading = computed(() => isRunReading(run.value));

  let unsub = null;
  let users = 0;

  function onEvent(e) {
    if (!e || !isRun(e.run)) return;
    run.value = e.run;
    if (ENDED.has(e.type) || ENDED.has(e.run.state)) refreshMap();
  }

  function subscribe() {
    if (!unsub) unsub = onCodemapEvent(onEvent);
  }

  async function refreshStatus() {
    const s = await fetchCodemapStatus();
    if (s?.ok && isRun(s.run)) run.value = s.run;
    return run.value;
  }

  async function refreshMap() {
    const [l, st] = await Promise.all([fetchLatestCodemap(), fetchCodemapStale()]);
    latest.value = l?.ok ? { map: l.map ?? null, failed: l.failed ?? null } : { map: null, failed: null };
    stale.value = st?.ok ? st : null;
  }

  async function refreshPreflight() {
    const p = await fetchCodemapPreflight();
    preflight.value = p ?? null;
    const clis = p?.ok ? p.clis ?? [] : [];
    if (!clis.some((c) => c.id === cli.value)) cli.value = defaultCliId(clis, p?.defaultProvider ?? null);
    return preflight.value;
  }

  /** Subscribes (once, shared) and reads the run state: the title bar calls it. */
  function start() {
    users += 1;
    subscribe();
    return refreshStatus();
  }

  /** Releases one start(); the subscription ends with the last one. */
  function stop() {
    users = Math.max(0, users - 1);
    if (users === 0) {
      unsub?.();
      unsub = null;
    }
  }

  /** Everything the screen shows: the preflight, the run, the latest map and its staleness. */
  async function load() {
    subscribe();
    loading.value = true;
    try {
      await Promise.all([refreshPreflight(), refreshStatus(), refreshMap()]);
    } finally {
      loading.value = false;
    }
  }

  /** CODEMAP_START after the user confirmed the warnings. Resolves to main's answer. */
  async function startRun(mode) {
    startError.value = null;
    const provider = cli.value;
    const res = await startCodemapRun({ provider, mode });
    if (!res?.ok) {
      startError.value = { code: res?.code ?? 'failed', message: res?.message ?? 'The code map run could not start.' };
      return res;
    }
    // The 'started' event may arrive before the answer; until it does, show the run as going.
    if (run.value?.runId !== res.runId || !isRunActive(run.value)) {
      run.value = {
        runId: res.runId,
        repoId: preflight.value?.repoId ?? null,
        provider: res.provider ?? provider,
        model: (preflight.value?.clis ?? []).find((c) => c.id === (res.provider ?? provider))?.displayName ?? null,
        mode: res.mode ?? mode,
        state: 'running',
        startedAt: res.startedAt ?? Date.now(),
        elapsedMs: 0,
        filesRead: 0,
        toolCalls: 0,
        recentActions: [],
        streamed: (res.provider ?? provider) === 'cli:claude',
        timeoutMs: preflight.value?.timeoutMs ?? null,
      };
    }
    return res;
  }

  /** CODEMAP_CANCEL. */
  async function cancel() {
    const res = await cancelCodemapRun();
    if (res?.ok === false && res.code === 'not_running') await refreshStatus();
    return res;
  }

  return { run, preflight, latest, stale, cli, startError, loading, running, reading, start, stop, load, refreshPreflight, refreshStatus, refreshMap, startRun, cancel };
});
