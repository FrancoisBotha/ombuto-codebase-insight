<script setup>
// Analysis Pipeline screen (screen id 'indexing'; prototype lines 182–237) on
// real worker events (epic 1 FR-006): overall progress, per-stage status and
// counts, the live event log, a failed stage's error and the features that
// unlock as stages finish. Epic 32 FR-188: a permanent sidebar entry; with no
// run in flight it shows the open commit's last run (status, rows written,
// skip or failure reason and duration) without starting one, and the header
// Re-run is the incremental re-analysis behind ⌘R.
// Extract history shows commit progress; when history is shallow or
// unreadable (epic 3 FR-023) a card explains why and "Continue Without
// History" goes on to the complexity-only results. "Fetch Full History"
// stays disabled: the app never modifies the repository.
// AI enrichment (epic 12 FR-079) is the optional LLM stage: it reads "Off in
// Settings" with the skip reason while "Module summaries (LLM)" is off.
// Embed code (epic 16 §6, SEMRET-007) is the optional embedding stage: chunk
// progress while it runs, and the skip reason ("Semantic search is off" or
// "Embedding model not downloaded") when skipped.
import { computed, onMounted, onBeforeUnmount, ref } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { stageFraction, shortSha, formatRelative, formatDuration } from '../lib/indexingModel.js';
import { historyIssue, HISTORY_UNAVAILABLE } from '../lib/historyModel.js';
import { aiStageLabels } from '../lib/moduleSummaryModel.js';
import { embedStageLabels } from '../lib/semanticSearchModel.js';
import { getModuleSummaries } from '../data/insightData.js';
import OmButton from '../components/ds/OmButton.vue';

const store = useInsightStore();
const repoStore = useRepoStore();

const LOG_LINES = 8;
/** The "Module summaries (LLM)" setting (null until main answers). */
const summariesOn = ref(null);
const now = ref(Date.now());
let ticker = null;

const STATUS = {
  pending: { icon: 'mdi-circle-outline', fg: 'var(--om-gray-400)', op: 0.55 },
  running: { icon: 'mdi-loading mdi-spin', fg: 'var(--om-teal)', op: 1 },
  done: { icon: 'mdi-check-circle', fg: 'var(--om-mint)', op: 1 },
  skipped: { icon: 'mdi-skip-next-circle-outline', fg: 'var(--om-gray-400)', op: 0.55 },
  failed: { icon: 'mdi-alert-circle', fg: 'var(--om-danger)', op: 1 },
};

const n = (v) => (Number.isFinite(v) ? v.toLocaleString() : null);

function count(s) {
  if (s.status === 'skipped') return 'Skipped';
  if (s.status === 'failed') return 'Failed';
  if (s.status === 'done') return n(s.rowsWritten) ?? n(s.total) ?? '—';
  if (s.status === 'running') {
    if (n(s.done) !== null && n(s.total) !== null) return n(s.done) + ' / ' + n(s.total);
    return n(s.done) ?? '…';
  }
  return n(s.total) !== null ? '0 / ' + n(s.total) : '—';
}

const repo = computed(() => repoStore.repo);
const inFlight = computed(() => repoStore.inFlight);

/** "running · started 2m ago", or "last run finished 3h ago · took 4m 12s" at rest. */
function runLine(run, running, at) {
  if (running) return 'running · started ' + (run.status === 'running' && run.startedAt ? formatRelative(run.startedAt, at) : 'just now');
  if (run.status === null) return 'no run yet';
  const verb = run.status === 'failed' ? 'failed' : run.status === 'done' ? 'finished' : run.status;
  const took = formatDuration(run.durationMs);
  return 'last run ' + verb + (run.finishedAt ? ' ' + formatRelative(run.finishedAt, at) : '') + (took ? ' · took ' + took : '');
}
const rerun = () => repoStore.reanalyse();
const idx = computed(() => {
  const run = repoStore.run;
  const pct = repoStore.progress * 100;
  const issue = historyIssue(run);
  const stages = run.stages.map((s) => {
    const st = STATUS[s.status] || STATUS.pending;
    const noHistory = s.id === 'extract_history' && issue !== null && s.status === 'skipped';
    const ai = aiStageLabels(s, { enabled: summariesOn.value }) ?? embedStageLabels(s);
    return {
      ...s,
      w: (stageFraction(s) * 100).toFixed(1) + '%',
      count: count(s),
      unitLabel: ai ? ai.unitLabel : noHistory ? HISTORY_UNAVAILABLE : s.status === 'skipped' ? 'not built yet' : s.unit || '',
      note: ai ? ai.note : (s.status === 'running' || (s.status === 'skipped' && !noHistory)) && s.message ? s.message : null,
      duration: formatDuration(s.durationMs),
      icon: st.icon,
      iconFg: st.fg,
      barFg: s.status === 'failed' ? 'var(--om-danger)' : s.optional ? 'var(--om-indigo)' : s.status === 'done' ? 'var(--om-mint)' : 'var(--om-teal)',
      op: st.op,
    };
  });
  const ready = repoStore.ready.map((r) => ({
    ...r,
    icon: r.ok ? r.icon : 'mdi-lock-outline',
    fg: r.ok ? 'var(--om-mint)' : 'var(--om-gray-400)',
    op: r.ok ? 1 : 0.6,
    cursor: r.ok ? 'pointer' : 'default',
    go: () => r.ok && store.go(r.id),
  }));
  const log = run.log.slice(-LOG_LINES);
  const sub = [
    repo.value?.path || '',
    (repo.value?.branch || 'detached') + ' @ ' + (shortSha(run.commitSha || repo.value?.headSha) || '—'),
    runLine(run, inFlight.value, now.value),
  ].join(' · ');
  return { pct: Math.round(pct), pctW: pct.toFixed(1) + '%', sub, stages, ready, log, error: run.status === 'failed' ? run.error : null, issue, notice: run.notice ?? null };
});
const canExplore = computed(() => repoStore.exploring);
const goInventory = () => canExplore.value && store.go('inventory');
/** FR-023: carry on without git history; Complexity is the complexity-only result. */
const continueWithoutHistory = () => store.go('complexity');
const ISSUE_TITLE = { shallow: 'This repository is a shallow clone.', git_error: 'Git history couldn’t be read.' };
const FETCH_TIP = 'Codebase Insight never modifies your repository. Fetch the full history yourself, then re-analyse.';

onMounted(() => {
  repoStore.ensureRun();
  getModuleSummaries().then((on) => { summariesOn.value = on; });
  ticker = setInterval(() => { now.value = Date.now(); }, 1000);
});
onBeforeUnmount(() => clearInterval(ticker));
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0">
    <div style="flex:1;display:flex;flex-direction:column;gap:2px">
      <div data-pipeline-title style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Analysis Pipeline</div>
      <div data-pipeline-sub style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ idx.sub }}</div>
    </div>
    <OmButton data-rerun variant="secondary" icon="refresh" :disabled="inFlight || repoStore.busy" title="Re-analyse  ⌘R" @click="rerun">Re-run</OmButton>
    <OmButton variant="secondary" icon="pause">Pause</OmButton>
  </div>
  <div style="flex:1;overflow:auto;padding:24px;display:grid;grid-template-columns:minmax(0,1.5fr) minmax(300px,1fr);gap:20px;align-content:start">
    <div style="display:flex;flex-direction:column;gap:16px">
      <div v-if="idx.notice" data-rebuild-notice style="display:flex;gap:10px;align-items:flex-start;padding:10px 14px;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
        <span class="mdi mdi-information-outline" style="font-size:1.05rem;color:var(--om-teal)"></span>
        <span style="font-size:.78rem;color:var(--om-text-value);line-height:1.5">{{ idx.notice }}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        <div style="display:flex;justify-content:space-between;align-items:baseline"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Overall</span><span data-overall style="font-family:var(--font-mono);font-size:.8rem;color:var(--om-text-strong)">{{ idx.pct }}%</span></div>
        <div style="height:6px;border-radius:3px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: idx.pctW, background: idx.error ? 'var(--om-danger)' : 'var(--om-mint)', transition: 'width .2s' }"></div></div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
        <div v-if="!idx.stages.length" style="padding:14px 16px;font-size:.78rem;color:var(--om-text-placeholder)">{{ inFlight ? 'Waiting for the pipeline to start…' : 'No run recorded for this commit yet.' }}</div>
        <div v-for="s in idx.stages" :key="s.id" :data-stage="s.id" :data-status="s.status" :style="{ display: 'grid', gridTemplateColumns: '24px minmax(0,1fr) auto', gap: '12px', padding: '14px 16px', borderBottom: '1px solid var(--om-border)', alignItems: 'start', opacity: s.op }">
          <span :class="'mdi ' + s.icon" :style="{ fontSize: '1.1rem', color: s.iconFg, marginTop: '1px' }"></span>
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0">
            <div style="display:flex;align-items:center;gap:8px"><span style="font-size:.88rem;font-weight:600;color:var(--om-text-strong)">{{ s.label }}</span><span v-if="s.optional" data-stage-badge style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;padding:0 6px;border-radius:999px;color:var(--ai);border:1px solid var(--ai-line)">{{ s.badge || 'Optional' }}</span></div>
            <span style="font-size:.72rem;color:var(--om-text-muted)">{{ s.detail }}</span>
            <span v-if="s.note" data-stage-message style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ s.note }}</span>
            <span v-if="s.error" data-stage-error style="font-size:.72rem;color:var(--om-danger);white-space:pre-wrap;word-break:break-word">{{ s.error }}</span>
            <div style="height:3px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: s.w, background: s.barFg }"></div></div>
          </div>
          <div style="display:flex;flex-direction:column;align-items:flex-end;gap:2px;min-width:120px">
            <span style="font-family:var(--font-mono);font-size:.82rem;color:var(--om-text-strong)">{{ s.count }}</span>
            <span style="font-size:.65rem;color:var(--om-text-muted)">{{ s.unitLabel }}</span>
            <span v-if="s.duration" data-stage-duration style="font-family:var(--font-mono);font-size:.65rem;color:var(--om-text-muted)" title="Duration">{{ s.duration }}</span>
          </div>
        </div>
      </div>
      <div data-log style="background:var(--om-terminal);border:1px solid var(--om-border);border-radius:6px;padding:10px 12px;font-family:var(--font-mono);font-size:.68rem;line-height:1.7;color:var(--om-text-muted)">
        <div v-if="!inFlight" data-log-rest style="color:var(--om-gray-400)">No run in progress</div>
        <div v-else-if="!idx.log.length" style="color:var(--om-gray-400)">Waiting for events…</div>
        <div v-for="(l, i) in idx.log" :key="i + l.t + l.m" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><span style="color:var(--om-gray-400)">{{ l.t }}</span>  {{ l.m }}</div>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:16px">
      <div v-if="idx.issue" data-history-issue :data-kind="idx.issue.kind" style="background:var(--om-card);border:1px solid var(--om-tone-yellow-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;gap:12px;padding:14px 16px;background:var(--om-tone-yellow-bg)">
          <span class="mdi mdi-source-commit" style="font-size:1.2rem;color:var(--om-tone-yellow-fg)"></span>
          <div style="display:flex;flex-direction:column;gap:4px;min-width:0">
            <span style="font-size:.9rem;font-weight:600;color:var(--om-tone-yellow-fg)">{{ ISSUE_TITLE[idx.issue.kind] }}</span>
            <span style="font-size:.76rem;color:var(--om-text-value);line-height:1.5;word-break:break-word">{{ idx.issue.reason }}</span>
          </div>
        </div>
        <div style="padding:12px 16px;display:flex;flex-direction:column;gap:10px">
          <span style="font-size:.72rem;color:var(--om-text-muted);line-height:1.5">Hotspots, churn and the history panels show “{{ HISTORY_UNAVAILABLE }}”. Hotspots ranks by complexity only.</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <OmButton variant="secondary" icon="download-outline" disabled :title="FETCH_TIP">Fetch Full History</OmButton>
            <OmButton variant="primary" icon="arrow-right" @click="continueWithoutHistory">Continue Without History</OmButton>
          </div>
        </div>
      </div>
      <div v-if="inFlight" data-explore style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:16px;display:flex;flex-direction:column;gap:12px">
        <div style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Start exploring now</div>
        <div style="font-size:.78rem;color:var(--om-text-muted);line-height:1.5">Results appear as each stage finishes. Partial views are marked until analysis completes.</div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <div v-for="r in idx.ready" :key="r.id" :data-ready="r.id" @click="r.go" v-hover="'background:var(--om-card-raised)'" :style="{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 10px', borderRadius: '6px', background: 'var(--om-inset)', fontSize: '.8rem', cursor: r.cursor, opacity: r.op }">
            <span :class="'mdi ' + r.icon" :style="{ color: r.fg }"></span>
            <span style="flex:1;color:var(--om-text)">{{ r.label }}</span>
            <span style="font-size:.65rem;color:var(--om-text-muted)">{{ r.state }}</span>
          </div>
        </div>
        <OmButton variant="primary" icon="arrow-right" :disabled="!canExplore" @click="goInventory">Explore Partial Results</OmButton>
      </div>
      <div style="display:flex;gap:10px;padding:12px 14px;border-radius:6px;background:var(--om-mint-tint);font-size:.75rem;line-height:1.5;color:var(--om-text-value)">
        <span class="mdi mdi-shield-lock-outline" style="color:var(--om-mint);font-size:1rem"></span>
        <span>Everything here runs on this machine. LLM summaries use <span style="font-family:var(--font-mono)">llama3.1:8b</span> via Ollama on localhost.</span>
      </div>
    </div>
  </div>
</template>
