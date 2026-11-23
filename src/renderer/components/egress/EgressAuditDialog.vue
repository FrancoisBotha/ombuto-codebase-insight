<script setup>
// The phone-home audit's confirmation dialog (EGRS-008, epic 35 §3 "Defaults
// and privacy"), shown before every run, like Code Map's: the provider (the
// LLM provider or a CLI agent with read-only tools), local or remote, and a
// rough size. The default is a local provider; with a remote one picked the
// dialog warns that code excerpts leave the machine. Nothing runs until the
// user clicks "Run audit".
import { computed, onMounted, ref } from 'vue';
import OmButton from '../ds/OmButton.vue';
import OmBadge from '../ds/OmBadge.vue';
import { auditDialog } from '../../lib/egressAuditModel.js';

const props = defineProps({
  /** EGRESS_AUDIT_PREFLIGHT ({ ok: true, ... }). */
  preflight: { type: Object, required: true },
});
const emit = defineEmits(['confirm', 'cancel']);

const picked = ref(props.preflight?.defaultProvider ?? null);
const d = computed(() => auditDialog(props.preflight, picked.value));
const box = ref(null);
onMounted(() => box.value?.focus?.());
function onKey(e) {
  if (e.key === 'Escape') emit('cancel');
}
const confirm = () => {
  if (d.value.canRun) emit('confirm', { provider: d.value.provider.id });
};
</script>

<template>
  <div style="position:fixed;inset:0;z-index:1250;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:24px">
    <div ref="box" data-test="eg-audit-dialog" role="dialog" aria-modal="true" aria-labelledby="eg-audit-dialog-title" tabindex="-1" @keydown="onKey"
      style="width:560px;max-width:100%;max-height:calc(100% - 40px);background:var(--om-dialog);border:1px solid var(--om-border);border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden;outline:none">
      <div style="padding:14px 18px;border-bottom:1px solid var(--om-border)">
        <span id="eg-audit-dialog-title" style="font-size:.9rem;font-weight:600;color:var(--om-text-strong)">Run a phone-home audit?</span>
      </div>
      <div style="flex:1;min-height:0;overflow:auto;padding:14px 18px;display:flex;flex-direction:column;gap:12px">
        <div style="font-size:.76rem;line-height:1.5;color:var(--om-text)">
          The AI resolves dynamic and environment variable destinations, looks for calls the inventory missed and judges each flagged destination. Every claim is checked against the code: only verified claims change a destination.
        </div>
        <div role="radiogroup" aria-label="Provider" style="display:flex;flex-direction:column;gap:6px">
          <label v-for="p in d.providers" :key="p.id" data-test="eg-audit-provider" :data-id="p.id" :data-remote="String(p.remote)"
            :style="{ display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 10px', borderRadius: '6px', cursor: 'pointer', border: '1px solid ' + (picked === p.id ? 'var(--om-mint)' : 'var(--om-border)'), background: 'var(--om-card-raised)', fontSize: '.78rem', color: 'var(--om-text-strong)' }">
            <input type="radio" name="eg-audit-provider" :value="p.id" :checked="picked === p.id" @change="picked = p.id" />
            <span style="margin-right:auto">{{ p.label }}<span v-if="p.kind === 'agent'" style="color:var(--om-text-muted)"> · CLI agent, read-only tools</span></span>
            <OmBadge kind="flag" :tone="p.remote ? 'orange' : 'green'">{{ p.where }}</OmBadge>
          </label>
          <div v-if="!d.providers.length" data-test="eg-audit-no-provider" style="font-size:.74rem;color:var(--om-text-muted)">No AI provider is set up. Choose one in Settings → LLM Provider, or install Claude Code or Gemini CLI.</div>
        </div>
        <div v-if="d.remoteWarning" data-test="eg-audit-remote-warning" style="display:flex;gap:8px;padding:9px 11px;border-radius:6px;border:1px solid var(--om-tone-yellow-border);background:var(--om-tone-yellow-bg);font-size:.74rem;line-height:1.45;color:var(--om-tone-yellow-fg)">
          <span class="mdi mdi-cloud-upload-outline" aria-hidden="true"></span><span>{{ d.remoteWarning }}</span>
        </div>
        <div v-else-if="d.localNote" data-test="eg-audit-local-note" style="font-size:.72rem;color:var(--om-text-muted)"><span class="mdi mdi-laptop" aria-hidden="true"></span> {{ d.localNote }}</div>
        <dl style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0;font-size:.74rem">
          <dt style="color:var(--om-text-muted)">Provider</dt>
          <dd data-test="eg-audit-dialog-provider" style="margin:0;color:var(--om-text-strong)">{{ d.provider ? d.provider.label + ' · ' + d.where : 'None picked' }}</dd>
          <dt style="color:var(--om-text-muted)">Rough size</dt>
          <dd data-test="eg-audit-dialog-size" style="margin:0;color:var(--om-text-strong)">{{ d.size }}</dd>
        </dl>
      </div>
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid var(--om-border)">
        <OmButton data-test="eg-audit-dialog-cancel" variant="secondary" @click="emit('cancel')">Cancel</OmButton>
        <OmButton data-test="eg-audit-confirm" variant="primary" :disabled="!d.canRun" @click="confirm">Run audit</OmButton>
      </div>
    </div>
  </div>
</template>
