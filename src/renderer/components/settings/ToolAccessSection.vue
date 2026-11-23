<script setup>
// Settings > MCP > AI tool access (moved from General by TOOLS-009) (epic 36 §3.4 / §3.5 / §6, FR-201,
// NFR-070, TOOLS-005). The "Allow AI tools to query this app's data" switch
// (off by default), the four scopes (metrics fixed on), "Connect an external
// agent" (Claude Code / Codex / Cursor: the command and config snippet for the
// open repo, paths resolved by main, each with Copy) and "Recent tool calls"
// (the last 50 entries of userData/tool-calls.jsonl, loaded each time the
// section opens). Data: fetchToolAccess / saveToolAccess /
// fetchToolAccessSnippets / fetchRecentToolCalls. View-model: lib/toolAccessModel.js.
import { computed, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { fetchToolAccess, saveToolAccess, fetchToolAccessSnippets, fetchRecentToolCalls, copyText } from '../../data/insightData.js';
import { SCOPE_ROWS, toolCallRows } from '../../lib/toolAccessModel.js';
import OmBadge from '../ds/OmBadge.vue';
import OmButton from '../ds/OmButton.vue';

const SWITCH_LABEL = "Allow AI tools to query this app's data";
const NOTE = "Tools can only read. They can't change your analysis or your repo.";

// TOOLS-009: the MCP tab's Available tools table follows the switch and scopes.
const emit = defineEmits(['change']);
const store = useInsightStore();

const access = ref({ enabled: false, scopes: { metrics: true, raw: true, source: true, ai: true } });
const saving = ref(false);
const snippets = ref(null);
const agentId = ref('claude-code');
const calls = ref([]);
const callsLoading = ref(true);

const agents = computed(() => snippets.value?.agents ?? []);
const agent = computed(() => agents.value.find((a) => a.id === agentId.value) ?? agents.value[0] ?? null);
const rows = computed(() => toolCallRows(calls.value));
watch(access, (v) => emit('change', { enabled: v.enabled, scopes: { ...v.scopes } }), { deep: true, immediate: true });

function applyResult(res) {
  if (res?.ok) {
    access.value = { enabled: res.enabled === true, scopes: { ...access.value.scopes, ...(res.scopes ?? {}) } };
    return true;
  }
  store.toast(res?.message ?? 'Could not save AI tool access');
  return false;
}

async function save(patch) {
  if (saving.value) return false;
  saving.value = true;
  try {
    return applyResult(await saveToolAccess(patch));
  } finally {
    saving.value = false;
  }
}

const toggleEnabled = () => save({ enabled: !access.value.enabled });

async function setScope(id, input) {
  const ok = await save({ scopes: { [id]: input.checked } });
  // A refused save puts the box back to the stored value.
  if (!ok) input.checked = access.value.scopes[id] !== false;
}

async function loadCalls() {
  callsLoading.value = true;
  try {
    calls.value = await fetchRecentToolCalls();
  } finally {
    callsLoading.value = false;
  }
}

async function copy(kind) {
  const a = agent.value;
  if (!a) return;
  const ok = await copyText(kind === 'command' ? a.command : a.config);
  store.toast(ok ? (kind === 'command' ? 'Command copied' : 'Config copied') : 'Could not copy to the clipboard');
}

onMounted(async () => {
  const [state, snip] = await Promise.all([fetchToolAccess(), fetchToolAccessSnippets(), loadCalls()]);
  if (state && typeof state === 'object') {
    access.value = { enabled: state.enabled === true, scopes: { ...access.value.scopes, ...(state.scopes ?? {}), metrics: true } };
  }
  snippets.value = snip && Array.isArray(snip.agents) ? snip : null;
});

const toggleStyle = (on) => ({ width: '34px', height: '18px', borderRadius: '999px', background: on ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (on) => ({ position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
const thStyle = 'text-align:left;padding:8px 10px;font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);border-bottom:1px solid var(--om-border);white-space:nowrap';
const label = 'font-size:.62rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const codeStyle = 'margin:0;padding:10px 12px;background:var(--om-surface);border:1px solid var(--om-border);border-radius:6px;font-family:var(--font-mono);font-size:.7rem;color:var(--om-text);white-space:pre-wrap;word-break:break-all;user-select:text';
</script>

<template>
  <div data-tool-access style="display:flex;flex-direction:column;gap:12px">
    <div style="display:flex;flex-direction:column;gap:2px">
      <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">AI tool access</span>
      <span style="font-size:.76rem;color:var(--om-text-muted)">Lets external agents (through the local MCP server) query what this app has learned about a repository. Off by default.</span>
    </div>

    <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
      <div style="padding:12px 14px;display:flex;align-items:center;gap:10px;border-bottom:1px solid var(--om-border)">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">{{ SWITCH_LABEL }}</span>
        <div data-tool-access-enabled role="switch" :aria-checked="String(access.enabled)" :aria-label="SWITCH_LABEL" @click="toggleEnabled" :style="toggleStyle(access.enabled)"><div :style="knobStyle(access.enabled)"></div></div>
      </div>
      <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;border-bottom:1px solid var(--om-border)">
        <span :style="label">Scopes</span>
        <label v-for="s in SCOPE_ROWS" :key="s.id" style="display:flex;align-items:flex-start;gap:8px;font-size:.78rem;color:var(--om-text)" :style="{ cursor: s.fixed ? 'default' : 'pointer' }">
          <input
            type="checkbox" :data-tool-scope="s.id" :checked="s.fixed || access.scopes[s.id] !== false" :disabled="s.fixed || saving"
            @change="setScope(s.id, $event.target)" style="margin-top:2px"
          />
          <span style="display:flex;flex-direction:column;gap:1px"><span><span style="font-family:var(--font-mono)">{{ s.id }}</span> · {{ s.label }}</span><span style="font-size:.7rem;color:var(--om-text-muted)">{{ s.detail }}</span></span>
        </label>
      </div>
      <div data-tool-access-note style="padding:10px 14px;font-size:.74rem;color:var(--om-text-muted);display:flex;gap:6px;align-items:center"><span class="mdi mdi-lock-outline"></span>{{ NOTE }}</div>
    </div>

    <div data-agent-setup style="display:flex;flex-direction:column;gap:8px">
      <span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Connect an external agent</span>
      <div v-if="!snippets" data-agent-no-repo style="padding:14px;font-size:.76rem;color:var(--om-text-muted);border:1px dashed var(--om-border);border-radius:8px">Open a repository to see the setup for it. Each repository has its own MCP server.</div>
      <div v-else style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div role="tablist" aria-label="External agent" style="display:flex;gap:4px;border-bottom:1px solid var(--om-border);padding:0 8px">
          <button
            v-for="a in agents" :key="a.id" role="tab" :data-agent-tab="a.id" :aria-selected="agent?.id === a.id" @click="agentId = a.id"
            :style="{ border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.78rem', fontWeight: 500, padding: '8px 12px 7px', cursor: 'pointer', color: agent?.id === a.id ? 'var(--om-mint)' : 'var(--om-text-muted)', borderBottom: '2px solid ' + (agent?.id === a.id ? 'var(--om-mint)' : 'transparent'), marginBottom: '-1px' }"
          >{{ a.label }}</button>
        </div>
        <div v-if="agent" style="padding:12px 14px;display:flex;flex-direction:column;gap:12px">
          <span style="font-size:.72rem;color:var(--om-text-muted)">For <span style="color:var(--om-text)">{{ snippets.repoName }}</span> ({{ snippets.repoPath }}) as the MCP server <span style="font-family:var(--font-mono)">{{ snippets.serverName }}</span>.</span>
          <div style="display:flex;flex-direction:column;gap:4px">
            <div style="display:flex;align-items:center;gap:8px"><span :style="label" style="flex:1">{{ agent.commandLabel }}</span><OmButton data-copy="command" variant="secondary" icon="content-copy" @click="copy('command')">Copy</OmButton></div>
            <pre data-agent-command :style="codeStyle">{{ agent.command }}</pre>
          </div>
          <div style="display:flex;flex-direction:column;gap:4px">
            <div style="display:flex;align-items:center;gap:8px"><span :style="label" style="flex:1">{{ agent.configLabel }}</span><OmButton data-copy="config" variant="secondary" icon="content-copy" @click="copy('config')">Copy</OmButton></div>
            <pre data-agent-config :style="codeStyle">{{ agent.config }}</pre>
            <span style="font-size:.7rem;color:var(--om-text-muted)">Config file: <span style="font-family:var(--font-mono)">{{ agent.configFile }}</span>. Restart the agent after adding it. The server refuses every call while the switch above is off.</span>
          </div>
        </div>
      </div>
    </div>

    <div data-tool-calls style="display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;align-items:center;gap:8px">
        <span style="flex:1;font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Recent tool calls</span>
        <OmButton data-tool-calls-refresh variant="secondary" icon="refresh" :disabled="callsLoading" @click="loadCalls">Refresh</OmButton>
      </div>
      <div v-if="callsLoading && !rows.length" style="padding:14px;font-size:.76rem;color:var(--om-text-muted)">Loading the call log…</div>
      <div v-else-if="!rows.length" data-tool-calls-empty style="display:flex;flex-direction:column;align-items:center;gap:6px;padding:24px;text-align:center;font-size:.76rem;color:var(--om-text-muted);border:1px dashed var(--om-border);border-radius:8px">
        <span class="mdi mdi-tools" style="font-size:1.4rem"></span>
        <span>No tool calls yet. When an external agent calls a tool, the call appears here.</span>
      </div>
      <div v-else style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:auto">
        <table style="width:100%;border-collapse:collapse;font-size:.74rem">
          <thead>
            <tr>
              <th :style="thStyle">Time</th>
              <th :style="thStyle">Caller</th>
              <th :style="thStyle">Tool</th>
              <th :style="thStyle + ';text-align:right'">Rows</th>
              <th :style="thStyle + ';text-align:right'">Duration</th>
              <th :style="thStyle">Status</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in rows" :key="r.key" data-tool-call-row style="border-bottom:1px solid var(--om-border)">
              <td style="padding:7px 10px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);white-space:nowrap">{{ r.time }}</td>
              <td style="padding:7px 10px;color:var(--om-text)">{{ r.caller }}</td>
              <td style="padding:7px 10px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text)">{{ r.tool }}</td>
              <td style="padding:7px 10px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);text-align:right" :title="r.rowsTitle">{{ r.rows }}</td>
              <td style="padding:7px 10px;font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);text-align:right;white-space:nowrap">{{ r.duration }}</td>
              <td style="padding:7px 10px"><OmBadge kind="flag" :tone="r.statusTone">{{ r.status }}</OmBadge></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  </div>
</template>
