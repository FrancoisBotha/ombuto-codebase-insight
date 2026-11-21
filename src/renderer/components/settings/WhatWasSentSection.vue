<script setup>
// Settings → "What was sent" (epic 11 FR-074, GUARD-008): every remote AI
// request in the guard log, newest first, in a table; selecting a row opens its
// detail card (payload hash, findings with rule and action, and the exact
// sent text when "Keep full sent text" was on). The Ask screen's "What was
// sent" link opens an entry by setting `guardLogSel` when it navigates here.
// View-model: lib/guardLogModel.js. Data: fetchGuardLog / fetchGuardLogEntry.
import { computed, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { fetchGuardLog, fetchGuardLogEntry } from '../../data/insightData.js';
import { guardLogRows, guardLogEmpty, guardLogDetail } from '../../lib/guardLogModel.js';
import OmBadge from '../ds/OmBadge.vue';
import OmButton from '../ds/OmButton.vue';

const PAGE = 50;

const store = useInsightStore();
const S = store.state;
const root = ref(null);

const page = ref(null);
const loading = ref(true);
const loadingMore = ref(false);
const entry = ref(null);
const entryLoading = ref(false);

const selectedId = computed(() => (Number.isSafeInteger(S.guardLogSel) && S.guardLogSel > 0 ? S.guardLogSel : null));
const rows = computed(() => guardLogRows(page.value, selectedId.value));
const empty = computed(() => guardLogEmpty(page.value));
const detail = computed(() => guardLogDetail(entry.value));
const hasMore = computed(() => Boolean(page.value?.hasMore));

async function load() {
  loading.value = true;
  page.value = await fetchGuardLog({ offset: 0, limit: PAGE });
  loading.value = false;
}

async function loadMore() {
  if (!page.value || loadingMore.value) return;
  loadingMore.value = true;
  try {
    const next = await fetchGuardLog({ offset: page.value.entries.length, limit: PAGE });
    if (next?.entries) {
      const seen = new Set(page.value.entries.map((e) => e.id));
      page.value = { ...next, entries: [...page.value.entries, ...next.entries.filter((e) => !seen.has(e.id))] };
    }
  } finally {
    loadingMore.value = false;
  }
}

let seq = 0;
async function openEntry(id) {
  const mine = ++seq;
  if (id === null) {
    entry.value = null;
    return;
  }
  entryLoading.value = true;
  const e = await fetchGuardLogEntry(id);
  if (mine !== seq) return;
  entry.value = e;
  entryLoading.value = false;
}

const select = (id) => store.setState({ guardLogSel: selectedId.value === id ? null : id });
const closeDetail = () => store.setState({ guardLogSel: null });

watch(selectedId, (id) => openEntry(id), { immediate: true });

onMounted(async () => {
  await load();
  // Opened from an Ask answer's link: bring the section into view.
  if (selectedId.value !== null) root.value?.scrollIntoView?.({ block: 'start' });
});

const thStyle = 'text-align:left;padding:8px 10px;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);border-bottom:1px solid var(--om-border);white-space:nowrap';
const label = 'font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <div ref="root" data-what-was-sent style="display:flex;flex-direction:column;gap:12px">
    <div style="display:flex;flex-direction:column;gap:2px">
      <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">What was sent</span>
      <span style="font-size:.76rem;color:var(--om-text-muted)">Every request to a remote AI provider, after the outbound guard checked it. Newest first. Local providers send nothing and are not listed.</span>
    </div>

    <div v-if="loading" style="padding:14px;font-size:.76rem;color:var(--om-text-muted)">Loading the request log…</div>

    <div v-else-if="empty" data-guard-log-empty style="display:flex;flex-direction:column;align-items:center;gap:6px;padding:24px;text-align:center;font-size:.76rem;color:var(--om-text-muted);border:1px dashed var(--om-border);border-radius:8px">
      <span class="mdi mdi-shield-check-outline" style="font-size:1.4rem"></span>
      <span>No remote requests have been made. When you use OpenRouter or a direct API, each request appears here.</span>
    </div>

    <template v-else>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:auto">
        <table style="width:100%;border-collapse:collapse;font-size:.74rem">
          <thead>
            <tr>
              <th :style="thStyle">Time</th>
              <th :style="thStyle">Provider</th>
              <th :style="thStyle">Model</th>
              <th :style="thStyle">Kind</th>
              <th :style="thStyle + ';text-align:right'">Bytes</th>
              <th :style="thStyle">Action</th>
              <th :style="thStyle">Findings</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="r in rows" :key="r.id" :data-guard-log-row="r.id" :data-selected="String(r.selected)"
              @click="select(r.id)" v-hover="'background:var(--om-card-raised)'"
              :style="{ cursor: 'pointer', background: r.selected ? 'var(--om-mint-tint)' : 'transparent', borderBottom: '1px solid var(--om-border)' }"
            >
              <td style="padding:7px 10px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);white-space:nowrap">{{ r.time }}</td>
              <td style="padding:7px 10px;color:var(--om-text);white-space:nowrap">{{ r.provider }}</td>
              <td style="padding:7px 10px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text);max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.model">{{ r.model }}</td>
              <td style="padding:7px 10px;color:var(--om-text)">{{ r.kind }}</td>
              <td style="padding:7px 10px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);text-align:right;white-space:nowrap">{{ r.bytes }}</td>
              <td style="padding:7px 10px" :title="r.actionTitle || null"><OmBadge kind="flag" :tone="r.actionTone">{{ r.action }}</OmBadge></td>
              <td style="padding:7px 10px;color:var(--om-text-value);white-space:nowrap">{{ r.findings }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="hasMore" style="display:flex;justify-content:center">
        <OmButton variant="secondary" :disabled="loadingMore" @click="loadMore">Show older requests</OmButton>
      </div>
    </template>

    <div v-if="selectedId !== null" data-guard-log-detail style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;align-items:center;gap:10px;padding:12px 14px;border-bottom:1px solid var(--om-border);background:var(--om-surface)">
        <span class="mdi mdi-shield-search" style="font-size:1.1rem;color:var(--om-text-muted)"></span>
        <span style="flex:1;font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Request #{{ selectedId }}</span>
        <OmBadge v-if="detail" kind="flag" :tone="detail.actionTone" :title="detail.actionTitle || null">{{ detail.action }}</OmBadge>
        <button class="om-ghost-icon" title="Close" @click="closeDetail" style="color:var(--om-text-muted)"><span class="mdi mdi-close"></span></button>
      </div>
      <div v-if="entryLoading" style="padding:14px;font-size:.76rem;color:var(--om-text-muted)">Loading…</div>
      <div v-else-if="!detail" style="padding:14px;font-size:.76rem;color:var(--om-text-muted)">This log entry could not be found.</div>
      <div v-else style="padding:14px;display:flex;flex-direction:column;gap:14px">
        <div style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px">
          <div style="display:flex;flex-direction:column;gap:3px"><span :style="label">Time</span><span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text)">{{ detail.time }}</span></div>
          <div style="display:flex;flex-direction:column;gap:3px"><span :style="label">Provider</span><span style="font-size:.76rem;color:var(--om-text)">{{ detail.provider }}</span></div>
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0"><span :style="label">Model</span><span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="detail.model">{{ detail.model }}</span></div>
          <div style="display:flex;flex-direction:column;gap:3px"><span :style="label">Kind · Bytes</span><span style="font-size:.76rem;color:var(--om-text)">{{ detail.kind }} · {{ detail.bytes }}</span></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:3px">
          <span :style="label">Payload SHA-256</span>
          <span data-guard-hash style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-value);word-break:break-all">{{ detail.hash }}</span>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <span :style="label">Findings</span>
          <span v-if="detail.noFindings" style="font-size:.76rem;color:var(--om-text-muted)">The guard found nothing to flag.</span>
          <div v-for="f in detail.findings" :key="f.key" data-guard-finding style="display:flex;align-items:center;gap:10px;padding:7px 10px;border-radius:6px;background:var(--om-card-raised);border:1px solid var(--om-border);font-size:.74rem">
            <span style="width:70px;color:var(--om-text-muted)">{{ f.tier }}</span>
            <span style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="f.message">{{ f.rule }}</span>
            <span v-if="f.span" style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);white-space:nowrap">{{ f.span }}</span>
            <OmBadge kind="flag" tone="neutral">{{ f.action }}</OmBadge>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <span :style="label">Sent text</span>
          <pre v-if="detail.hasSentText" data-guard-sent-text style="margin:0;max-height:320px;overflow:auto;padding:10px 12px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border);font-family:var(--font-mono);font-size:.7rem;color:var(--om-text);white-space:pre-wrap;word-break:break-word">{{ detail.sentText }}</pre>
          <div v-else data-guard-not-kept style="display:flex;gap:8px;padding:8px 12px;border-radius:6px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg);font-size:.72rem;line-height:1.45"><span class="mdi mdi-information-outline"></span><span>{{ detail.note }}</span></div>
        </div>
      </div>
    </div>
  </div>
</template>
