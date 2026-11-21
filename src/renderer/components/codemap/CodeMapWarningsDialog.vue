<script setup>
// The code map warnings dialog (epic 26 CMAP-004, FR-162, §3 "Warnings before
// every run", §6). Shown before every run, with no "don't ask again": reads
// the codebase (bypassing the outbound guard), uses a lot of context, takes a
// long time; plus the working tree warning, the CLI and model, and the run
// timeout. Nothing runs until the user clicks "Generate code map".
import { computed, onMounted, ref } from 'vue';
import OmButton from '../ds/OmButton.vue';
import { warningRows, worktreeWarning, timeoutText, cliLabel } from '../../lib/codemapModel.js';

const props = defineProps({
  /** CODEMAP_PREFLIGHT ({ ok: true, ... }). */
  preflight: { type: Object, required: true },
  /** 'full' | 'update'. */
  mode: { type: String, default: 'full' },
  /** The picked CLI id. */
  cliId: { type: String, default: null },
});
const emit = defineEmits(['confirm', 'cancel']);

const rows = computed(() => warningRows(props.preflight, props.mode));
const worktree = computed(() => worktreeWarning(props.preflight.commit));
const cli = computed(() => (props.preflight.clis ?? []).find((c) => c.id === props.cliId) ?? null);
const title = computed(() => (props.mode === 'update' ? 'Update the code map?' : 'Generate a code map?'));
const box = ref(null);
onMounted(() => box.value?.focus?.());
function onKey(e) {
  if (e.key === 'Escape') emit('cancel');
}
</script>

<template>
  <div style="position:absolute;inset:0;z-index:1250;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:24px">
    <div ref="box" data-cm-dialog :data-mode="mode" role="dialog" aria-modal="true" aria-labelledby="cm-dialog-title" tabindex="-1" @keydown="onKey"
      style="width:620px;max-width:100%;max-height:calc(100% - 40px);background:var(--om-dialog);border:1px solid var(--om-border);border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden;outline:none">
      <div style="padding:14px 18px;border-bottom:1px solid var(--om-border)">
        <span id="cm-dialog-title" style="font-size:.9rem;font-weight:600;color:var(--om-text-strong)">{{ title }}</span>
      </div>
      <div style="flex:1;min-height:0;overflow:auto;padding:14px 18px;display:flex;flex-direction:column;gap:10px">
        <div v-for="r in rows" :key="r.key" :data-cm-row="r.key"
          :style="{ display: 'flex', gap: '10px', padding: '9px 11px', borderRadius: '6px', border: '1px solid ' + (r.bypass ? 'var(--om-tone-yellow-border)' : 'var(--om-border)'), background: r.bypass ? 'var(--om-tone-yellow-bg)' : 'var(--om-card-raised)' }">
          <span :class="'mdi ' + r.icon" aria-hidden="true" :style="{ fontSize: '1.1rem', color: r.bypass ? 'var(--om-tone-yellow-fg)' : 'var(--om-text-muted)' }"></span>
          <div style="display:flex;flex-direction:column;gap:3px;min-width:0">
            <span :style="{ fontSize: '.78rem', fontWeight: 600, color: r.bypass ? 'var(--om-tone-yellow-fg)' : 'var(--om-text-strong)' }">{{ r.title }}</span>
            <span style="font-size:.74rem;line-height:1.45;color:var(--om-text)">{{ r.text }}</span>
          </div>
        </div>
        <div v-if="worktree" data-cm-worktree style="display:flex;gap:8px;padding:8px 11px;border-radius:6px;border:1px solid var(--om-tone-yellow-border);font-size:.74rem;line-height:1.45;color:var(--om-text)">
          <span class="mdi mdi-source-branch-sync" aria-hidden="true" style="color:var(--om-tone-yellow-fg)"></span><span>{{ worktree }}</span>
        </div>
        <dl style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0;font-size:.74rem">
          <dt style="color:var(--om-text-muted)">CLI and model</dt>
          <dd data-cm-cli-model style="margin:0;color:var(--om-text-strong)">{{ cliLabel(cli) || 'No CLI picked' }} · the CLI’s own default model</dd>
          <dt style="color:var(--om-text-muted)">Timeout</dt>
          <dd data-cm-timeout style="margin:0;color:var(--om-text-strong)">Stops after {{ timeoutText(preflight.timeoutMs) }} (Settings → Local CLI)</dd>
        </dl>
      </div>
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid var(--om-border)">
        <OmButton data-cm-dialog-cancel variant="secondary" @click="emit('cancel')">Cancel</OmButton>
        <OmButton data-cm-confirm variant="primary" :disabled="!cli" @click="emit('confirm')">Generate code map</OmButton>
      </div>
    </div>
  </div>
</template>
