<script setup>
// Settings → Outbound Guard (epic 11 FR-071, FR-072, FR-073; GUARD-006).
// Sets off / warn / redact / block for secrets, PII and the deny-list
// (defaults redact / warn / block), edits the deny-list terms and paths, and
// toggles "Keep full sent text". Applies to every remote request (OpenRouter,
// the Direct API and a remote Ollama server). Saved in main straight away.
// Epic 13 (FR-085, FR-086, LCLI-007): the optional Local-LLM check — a toggle
// (off by default), its off / warn / redact / block action, the fail-closed
// note, and the measured check latency once a check has run.
import { computed, ref } from 'vue';
import {
  fetchGuardSettings, saveGuardSettings, fetchLlmGuardSettings, saveLlmGuardSettings, fetchLlmGuardLatency,
} from '../../data/insightData.js';
import {
  GUARD_CHECKS, GUARD_ACTIONS, GUARD_ACTION_LABELS, DEFAULT_GUARD_SETTINGS, normalizeGuardSettings,
} from '../../lib/remoteAiModel.js';
import {
  DEFAULT_LLM_GUARD_SETTINGS, normalizeLlmGuardSettings, llmGuardLatencyText, LLM_GUARD_FAIL_CLOSED_NOTE,
} from '../../lib/llmGuardModel.js';
import ListEditor from './ListEditor.vue';

const settings = ref(normalizeGuardSettings(DEFAULT_GUARD_SETTINGS));
const saving = ref(false);
const error = ref('');

fetchGuardSettings().then((s) => { if (s) settings.value = normalizeGuardSettings(s); });

async function save(patch) {
  if (saving.value) return;
  saving.value = true;
  error.value = '';
  try {
    const res = await saveGuardSettings(patch);
    if (!res?.ok) {
      error.value = res?.message || 'Could not save the guard settings.';
      return;
    }
    settings.value = normalizeGuardSettings(res.settings);
  } finally {
    saving.value = false;
  }
}

// --- the Local-LLM check (epic 13) ---
const llm = ref(normalizeLlmGuardSettings(DEFAULT_LLM_GUARD_SETTINGS));
const llmLatencyMs = ref(null);
const llmSaving = ref(false);
const llmError = ref('');
const llmLatency = computed(() => llmGuardLatencyText(llmLatencyMs.value ?? llm.value.llmTierLastLatencyMs));

fetchLlmGuardSettings().then((s) => { if (s) llm.value = normalizeLlmGuardSettings(s); });
fetchLlmGuardLatency().then((r) => { if (Number.isFinite(r?.latencyMs)) llmLatencyMs.value = r.latencyMs; });

async function saveLlm(patch) {
  if (llmSaving.value) return;
  llmSaving.value = true;
  llmError.value = '';
  try {
    const res = await saveLlmGuardSettings(patch);
    if (!res?.ok) {
      llmError.value = res?.message || 'Could not save the Local-LLM check.';
      return;
    }
    llm.value = normalizeLlmGuardSettings(res.settings);
  } finally {
    llmSaving.value = false;
  }
}

const toggleLlm = () => saveLlm({ llmTierEnabled: !llm.value.llmTierEnabled });
const setLlmAction = (action) => { if (llm.value.llmTierAction !== action) saveLlm({ llmTierAction: action }); };

const setAction = (check, action) => { if (settings.value.actions[check] !== action) save({ actions: { [check]: action } }); };
const toggleKeep = () => save({ keepFullSentText: !settings.value.keepFullSentText });

const ACTION_TONE = { off: 'var(--om-gray-500)', warn: 'var(--om-tone-yellow-fg)', redact: 'var(--om-blue-action)', block: 'var(--om-danger)' };
const actionStyle = (on, action) => ({
  border: 'none', fontFamily: 'inherit', fontSize: '.74rem', fontWeight: 500, padding: '5px 12px', cursor: 'pointer',
  color: on ? '#fff' : 'var(--om-text-muted)', background: on ? ACTION_TONE[action] : 'transparent', transition: 'background-color .15s',
});
const toggleStyle = (on) => ({ width: '34px', height: '18px', borderRadius: '999px', background: on ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (on) => ({ position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
</script>

<template>
  <div data-guard-settings style="display:flex;flex-direction:column;gap:12px">
    <div style="display:flex;flex-direction:column;gap:2px">
      <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Outbound Guard</span>
      <span style="font-size:.76rem;color:var(--om-text-muted)">Checks every request to a remote provider before it leaves this machine. Warn shows the flagged spans and asks first; Redact replaces them; Block refuses the request.</span>
    </div>
    <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
      <div v-for="c in GUARD_CHECKS" :key="c.id" style="padding:12px 14px;display:flex;align-items:center;gap:12px;border-bottom:1px solid var(--om-border)">
        <div style="flex:1;display:flex;flex-direction:column;gap:2px;min-width:0"><span style="font-size:.82rem;font-weight:500;color:var(--om-text-strong)">{{ c.label }}</span><span style="font-size:.72rem;color:var(--om-text-muted)">{{ c.description }}</span></div>
        <div :data-guard-action="c.id" role="group" :aria-label="c.label + ' action'" style="display:flex;border:1px solid var(--om-border);border-radius:6px;overflow:hidden;flex-shrink:0">
          <button v-for="a in GUARD_ACTIONS" :key="a" :data-action="a" :aria-pressed="String(settings.actions[c.id] === a)" :disabled="saving" @click="setAction(c.id, a)" :style="actionStyle(settings.actions[c.id] === a, a)">{{ GUARD_ACTION_LABELS[a] }}</button>
        </div>
      </div>
      <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;border-bottom:1px solid var(--om-border)">
        <div style="display:flex;flex-direction:column;gap:2px"><span style="font-size:.82rem;font-weight:500;color:var(--om-text-strong)">Deny-list terms</span><span style="font-size:.72rem;color:var(--om-text-muted)">Words such as project or customer names that must not be sent (case-insensitive).</span></div>
        <ListEditor name="deny-terms" :items="settings.denyTerms" placeholder="Add a term, e.g. Project Falcon" empty-text="No terms." :disabled="saving" @change="(list) => save({ denyTerms: list })" />
      </div>
      <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;border-bottom:1px solid var(--om-border)">
        <div style="display:flex;flex-direction:column;gap:2px"><span style="font-size:.82rem;font-weight:500;color:var(--om-text-strong)">Deny-list paths</span><span style="font-size:.72rem;color:var(--om-text-muted)">Paths that must not appear in a request (matched on folder boundaries; * and ** wildcards), e.g. internal/billing or config/*.yml.</span></div>
        <ListEditor name="deny-paths" :items="settings.denyPaths" placeholder="Add a path or glob, e.g. internal/**" empty-text="No paths." mono :disabled="saving" @change="(list) => save({ denyPaths: list })" />
      </div>
      <div data-llm-guard style="padding:12px 14px;display:flex;flex-direction:column;gap:8px;border-bottom:1px solid var(--om-border)">
        <div style="display:flex;align-items:center;gap:12px">
          <div style="flex:1;display:flex;flex-direction:column;gap:2px;min-width:0"><span style="font-size:.82rem;font-weight:500;color:var(--om-text-strong)">Local-LLM check</span><span style="font-size:.72rem;color:var(--om-text-muted)">A second check: the local model reviews each outgoing request and its findings get this action. Off by default.</span></div>
          <div data-llm-guard-action role="group" aria-label="Local-LLM check action" :style="{ display: 'flex', border: '1px solid var(--om-border)', borderRadius: '6px', overflow: 'hidden', flexShrink: 0, opacity: llm.llmTierEnabled ? 1 : 0.55 }">
            <button v-for="a in GUARD_ACTIONS" :key="a" :data-action="a" :aria-pressed="String(llm.llmTierAction === a)" :disabled="llmSaving" @click="setLlmAction(a)" :style="actionStyle(llm.llmTierAction === a, a)">{{ GUARD_ACTION_LABELS[a] }}</button>
          </div>
          <div data-llm-guard-toggle role="switch" :aria-checked="String(llm.llmTierEnabled)" aria-label="Local-LLM check" @click="toggleLlm" :style="toggleStyle(llm.llmTierEnabled)"><div :style="knobStyle(llm.llmTierEnabled)"></div></div>
        </div>
        <span data-llm-guard-note style="font-size:.72rem;color:var(--om-tone-yellow-fg);display:flex;gap:6px;align-items:flex-start"><span class="mdi mdi-shield-alert-outline"></span><span>{{ LLM_GUARD_FAIL_CLOSED_NOTE }}</span></span>
        <span v-if="llmLatency" data-llm-guard-latency style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ llmLatency }}</span>
        <span v-if="llmError" data-llm-guard-error role="alert" style="font-size:.72rem;color:var(--om-danger)">{{ llmError }}</span>
      </div>
      <div style="padding:12px 14px;display:flex;align-items:center;gap:10px">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">Keep full sent text <span style="color:var(--om-text-muted);font-size:.72rem">— stores the exact text of each remote request in “What was sent”; otherwise only its hash and size</span></span>
        <div data-guard-keep-sent role="switch" :aria-checked="String(settings.keepFullSentText)" aria-label="Keep full sent text" @click="toggleKeep" :style="toggleStyle(settings.keepFullSentText)"><div :style="knobStyle(settings.keepFullSentText)"></div></div>
      </div>
    </div>
    <span v-if="error" data-guard-error role="alert" style="font-size:.72rem;color:var(--om-danger)">{{ error }}</span>
  </div>
</template>
