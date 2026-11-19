<script setup>
// The guard warn / approve dialog (epic 11 GUARD-007, FR-069, FR-072). Opens
// on a GUARD_DECISION_EVENT request, in the warning tone: the flagged spans in
// context with their rule and, with "ask before each request", the exact
// payload. Send redacted / Send anyway / Cancel go back to main over
// GUARD_DECISION_RESPOND (stores/guardStore.js). Escape cancels.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useGuardStore } from '../../stores/guardStore.js';
import { guardDialogView } from '../../lib/guardDialogModel.js';
import OmButton from '../ds/OmButton.vue';
import OmBadge from '../ds/OmBadge.vue';

const guard = useGuardStore();
const view = computed(() => (guard.current ? guardDialogView(guard.current) : null));
const box = ref(null);

onMounted(() => guard.start());
onBeforeUnmount(() => guard.stop());

// Focus the dialog when a request opens, so Escape works straight away.
watch(() => view.value?.requestId, async (id) => {
  if (!id) return;
  await nextTick();
  box.value?.focus?.();
});

const choose = (choice) => guard.respond(choice);
function onKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    choose('cancel');
  }
}
</script>

<template>
  <div v-if="view" style="position:absolute;inset:0;z-index:1250;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:24px">
    <div ref="box" data-test="guard-dialog" role="dialog" aria-modal="true" aria-labelledby="guard-dialog-title" :data-tone="view.tone" tabindex="-1" @keydown="onKey"
      style="width:680px;max-width:100%;max-height:calc(100% - 40px);background:var(--om-dialog);border:1px solid var(--om-tone-yellow-border);border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden;outline:none">
      <div style="display:flex;align-items:flex-start;gap:10px;padding:14px 18px;border-bottom:1px solid var(--om-border);background:var(--om-tone-yellow-bg)">
        <span class="mdi mdi-shield-alert-outline" style="font-size:1.2rem;color:var(--om-tone-yellow-fg)"></span>
        <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:0">
          <span id="guard-dialog-title" style="font-size:.9rem;font-weight:600;color:var(--om-tone-yellow-fg)">{{ view.title }}</span>
          <span style="font-size:.74rem;color:var(--om-text-value);line-height:1.45">{{ view.intro }} To: <span style="font-family:var(--font-mono)">{{ view.destination }}</span></span>
        </div>
        <OmBadge v-if="view.findingCount" kind="flag" tone="yellow">{{ view.findingCount }} FLAGGED</OmBadge>
      </div>
      <div style="flex:1;min-height:0;overflow:auto;padding:14px 18px;display:flex;flex-direction:column;gap:12px">
        <div v-if="view.reason" data-test="guard-reason" style="display:flex;gap:8px;font-size:.76rem;color:var(--om-text);line-height:1.45"><span class="mdi mdi-information-outline" style="color:var(--om-tone-yellow-fg)"></span><span>{{ view.reason }}</span></div>
        <div v-if="view.findingCount" style="display:flex;flex-direction:column;gap:6px">
          <div v-for="f in view.findings" :key="f.key" data-test="guard-finding" style="display:flex;flex-direction:column;gap:5px;padding:8px 10px;border-radius:6px;border:1px solid var(--om-border);background:var(--om-card-raised)">
            <div data-test="guard-finding-rule" style="display:flex;align-items:center;gap:6px;font-size:.68rem;color:var(--om-text-muted)">
              <span style="font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-tone-yellow-fg)">{{ f.tierLabel }}</span>
              <span>·</span><span style="color:var(--om-text-strong)">{{ f.ruleLabel }}</span>
              <span v-if="f.actionLabel" style="margin-left:auto;font-family:var(--font-mono)">{{ f.actionLabel }}</span>
            </div>
            <div style="font-family:var(--font-mono);font-size:.72rem;line-height:1.5;color:var(--om-text-muted);white-space:pre-wrap;word-break:break-word"><span>{{ f.before }}</span><mark data-test="guard-finding-match" style="background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);border:1px solid var(--om-tone-yellow-border);border-radius:3px;padding:0 2px">{{ f.match }}</mark><span>{{ f.after }}</span></div>
          </div>
        </div>
        <div v-if="view.showPayload" data-test="guard-payload" style="display:flex;flex-direction:column;gap:6px">
          <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-label)">Exactly what will be sent <span style="font-family:var(--font-mono);font-weight:400;text-transform:none;color:var(--om-text-muted)">· {{ view.payloadBytes }} bytes</span></span>
          <div v-for="m in view.payload" :key="m.key" data-test="guard-payload-message" style="display:flex;flex-direction:column;gap:3px">
            <span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted)">{{ m.role }}</span>
            <pre style="margin:0;max-height:220px;overflow:auto;padding:8px 10px;border-radius:6px;border:1px solid var(--om-border);background:var(--om-surface);font-family:var(--font-mono);font-size:.7rem;line-height:1.5;color:var(--om-text);white-space:pre-wrap;word-break:break-word">{{ m.content }}</pre>
          </div>
        </div>
      </div>
      <div style="display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:12px 18px;border-top:1px solid var(--om-border)">
        <OmButton v-for="c in view.choices" :key="c.choice" data-test="guard-choice" :data-choice="c.choice" :variant="c.variant" :icon="c.icon" @click="choose(c.choice)">{{ c.label }}</OmButton>
      </div>
    </div>
  </div>
</template>
