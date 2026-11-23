<script setup>
// One Ask answer as an AI block (epic 10 FR-064, FR-065; epic 16 FR-103,
// FR-104). The eyebrow names the provider and model and carries the
// retrieval-mode chip; snippets and citations found by the semantic leg show
// the "Found by meaning" marker; "Ask again with…" offers the other available
// modes. views/AskView.vue builds the view model (see `msgs` there) and lays
// re-runs out side by side.
// Epic 36 (TOOLS-008, FR-202, §6): an investigate answer has a collapsible
// Steps list above Sources (the citation chips): each step's tool, arguments
// and row count, an expandable result table (rows as returned), the guard chip
// (sent, redacted, withheld) for a remote provider, and a link to the related
// screen where there is one (emitted as open-step).
import AskMarkdown from './AskMarkdown.vue';
import { SEMANTIC_MARKER } from '../lib/askModel.js';
import { NO_LINE_CITATIONS_CHIP } from '../lib/investigateModel.js';

defineProps({
  m: { type: Object, required: true },
  /** Inside a side-by-side comparison: take the column's full width. */
  compare: { type: Boolean, default: false },
});
const emit = defineEmits(['sent', 'again', 'snippet', 'open-step']);
const GUARD_TONES = {
  sent: { background: 'var(--om-tone-green-bg, var(--om-mint-tint))', color: 'var(--om-tone-green-fg, var(--om-mint))' },
  redacted: { background: 'var(--om-tone-amber-bg, var(--om-inset))', color: 'var(--om-tone-amber-fg, var(--om-text-value))' },
  withheld: { background: 'var(--om-tone-red-bg)', color: 'var(--om-tone-red-fg)' },
};
const guardStyle = (g) => ({ fontFamily: 'var(--font-mono)', fontSize: '.6rem', padding: '0 7px', borderRadius: '999px', ...(GUARD_TONES[g.decision] ?? {}) });
const marker = SEMANTIC_MARKER;
</script>

<template>
  <div data-test="ask-answer" data-ai :data-status="m.status" :data-mode="m.retrievalMode" :style="{ display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: compare ? 'none' : '92%', minWidth: 0, padding: '12px 14px', border: '1px dashed var(--ai-line)', background: 'var(--ai-bg)', borderRadius: '8px' }">
    <span data-test="ask-eyebrow" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)">
      <span style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-creation"></span>AI answer</span>
      <span v-if="m.source.provider" data-test="ask-eyebrow-provider" style="font-weight:500;color:var(--om-text-muted)">· {{ m.source.provider }}</span>
      <span v-if="m.source.model" data-test="ask-eyebrow-model" style="font-weight:500;text-transform:none;letter-spacing:0;font-family:var(--font-mono);color:var(--om-text-muted)">· {{ m.source.model }}</span>
      <span v-if="m.investigate" data-test="ask-investigate-chip" title="Answered with Investigate with tools" style="font-family:var(--font-mono);font-size:.6rem;font-weight:500;text-transform:none;letter-spacing:0;padding:1px 7px;border-radius:999px;border:1px solid var(--ai-line);color:var(--ai)"><span class="mdi mdi-tools"></span> Investigate</span>
      <span v-else data-test="ask-mode-chip" :data-mode="m.retrievalMode" title="The retrieval mode this answer used" style="font-family:var(--font-mono);font-size:.6rem;font-weight:500;text-transform:none;letter-spacing:0;padding:1px 7px;border-radius:999px;border:1px solid var(--ai-line);color:var(--ai)">{{ m.modeLabel }}</span>
    </span>
    <div v-if="m.streaming && m.steps.length" data-test="ask-thinking" style="display:flex;flex-direction:column;gap:6px">
      <div v-for="s in m.steps" :key="s.key" data-test="ask-step" :data-state="s.state" :data-step="s.step" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span :class="'mdi ' + (s.step === 'lexical_fallback' ? 'mdi-information-outline' : s.state === 'done' ? 'mdi-check' : 'mdi-loading mdi-spin')" style="color:var(--ai)"></span>{{ s.label }}</div>
    </div>
    <div v-else-if="m.streaming" data-test="ask-thinking" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span class="mdi mdi-loading mdi-spin" style="color:var(--ai)"></span>Starting…</div>
    <span v-if="!m.streaming && m.fallback" style="display:flex;align-items:center;gap:6px;font-size:.68rem;color:var(--om-text-muted)"><span class="mdi mdi-information-outline"></span><span data-test="ask-fallback">{{ m.fallback }}</span></span>
    <AskMarkdown v-if="m.text" :text="m.text" />
    <span v-if="m.stopped" style="font-size:.68rem;color:var(--om-text-muted)"><span class="mdi mdi-stop-circle-outline"></span> Stopped — this partial answer was not saved.</span>
    <span v-if="m.noLineCitations" data-test="ask-no-line-citations" style="display:inline-flex;align-self:flex-start;align-items:center;gap:4px;font-size:.62rem;font-weight:500;padding:1px 8px;border-radius:999px;background:var(--om-inset);color:var(--om-text-muted);border:1px solid var(--om-border)">{{ NO_LINE_CITATIONS_CHIP }}</span>
    <details v-if="m.toolSteps && m.toolSteps.length" data-test="ask-steps" style="font-size:.7rem;color:var(--om-text-value);border:1px solid var(--om-border);border-radius:6px;padding:6px 10px;background:var(--om-card)">
      <summary style="cursor:pointer;font-size:.68rem;font-weight:600;color:var(--om-text-label)"><span class="mdi mdi-tools"></span> Steps · {{ m.toolSteps.length }} {{ m.toolSteps.length === 1 ? 'step' : 'steps' }}</summary>
      <ol style="list-style:none;margin:8px 0 0;padding:0;display:flex;flex-direction:column;gap:8px">
        <li v-for="s in m.toolSteps" :key="s.key" data-test="ask-tool-step" :data-seq="s.seq" :data-status="s.status" style="display:flex;flex-direction:column;gap:4px;min-width:0">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)">Step {{ s.seq }}</span>
            <span data-test="ask-tool-step-tool" style="font-family:var(--font-mono);font-weight:600;color:var(--om-text-strong)">{{ s.tool }}</span>
            <span data-test="ask-tool-step-rows" style="font-size:.64rem;color:var(--om-text-muted)">{{ s.rowsText }}</span>
            <span v-if="s.guard" data-test="ask-guard-chip" :data-decision="s.guard.decision" :title="s.guard.tip" :style="guardStyle(s.guard)">{{ s.guard.label }}</span>
            <button v-if="s.screen" data-test="ask-tool-step-open" :title="s.screen.label" @click="emit('open-step', s.screen)" style="margin-left:auto;display:flex;align-items:center;gap:3px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.62rem;color:var(--om-tone-blue-fg);cursor:pointer;text-decoration:underline"><span class="mdi mdi-open-in-app"></span>{{ s.screen.label }}</button>
          </div>
          <code data-test="ask-tool-step-args" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-label);white-space:pre-wrap;word-break:break-all">{{ s.argsText }}</code>
          <details v-if="s.table" data-test="ask-tool-step-result" style="font-size:.62rem">
            <summary style="cursor:pointer;color:var(--om-text-muted)">Result</summary>
            <div v-if="s.table.error" style="margin-top:4px;color:var(--om-tone-red-fg)">{{ s.table.error }}</div>
            <div v-else-if="!s.table.rows.length" style="margin-top:4px;color:var(--om-text-muted)">No rows.</div>
            <div v-else style="margin-top:4px;max-height:260px;overflow:auto;border:1px solid var(--om-border);border-radius:4px">
              <table style="border-collapse:collapse;font-family:var(--font-mono);font-size:.6rem;width:max-content;min-width:100%">
                <thead><tr><th v-for="c in s.table.columns" :key="c" style="position:sticky;top:0;background:var(--om-inset);text-align:left;padding:3px 6px;border-bottom:1px solid var(--om-border);color:var(--om-text-label)">{{ c }}</th></tr></thead>
                <tbody><tr v-for="(r, i) in s.table.rows" :key="i"><td v-for="(cell, j) in r" :key="j" style="padding:2px 6px;border-bottom:1px solid var(--om-border);color:var(--om-text-value);max-width:320px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="cell">{{ cell }}</td></tr></tbody>
              </table>
              <div v-if="s.table.truncated" style="padding:3px 6px;color:var(--om-text-muted)">Truncated: {{ s.table.rows.length }} of {{ s.table.total }} rows shown.</div>
            </div>
          </details>
        </li>
      </ol>
    </details>
    <div v-if="m.stepChips && m.stepChips.length" style="display:flex;flex-wrap:wrap;gap:5px">
      <span v-for="c in m.stepChips" :key="c.key" data-test="ask-step-cite" :data-valid="String(c.valid)" :title="c.tip" :style="{ display: 'flex', alignItems: 'center', gap: '4px', fontFamily: 'var(--font-mono)', fontSize: '.66rem', padding: '2px 8px', borderRadius: '999px', background: c.valid ? 'var(--ai-bg)' : 'var(--om-inset)', border: '1px solid var(--ai-line)', color: c.valid ? 'var(--ai)' : 'var(--om-text-muted)', textDecoration: c.valid ? 'none' : 'line-through' }"><span :class="'mdi ' + (c.valid ? 'mdi-table-check' : 'mdi-alert-circle-outline')"></span>{{ c.label }}</span>
    </div>
    <div v-if="m.chips.length" style="display:flex;flex-wrap:wrap;gap:5px">
      <button v-for="c in m.chips" :key="c.key" data-test="ask-cite" :data-valid="String(c.valid)" :data-semantic="String(c.semantic)" :title="c.tip" :style="c.style" @click="c.pick"><span :class="'mdi ' + (c.valid ? 'mdi-code-tags' : 'mdi-alert-circle-outline')"></span>{{ c.label }}<span v-if="c.semantic" data-test="ask-semantic-marker" :class="'mdi ' + marker.icon" :title="marker.tip" :aria-label="marker.tip"></span></button>
    </div>
    <details v-if="m.snippetRows.length" data-test="ask-snippets" style="font-size:.66rem;color:var(--om-text-muted)">
      <summary style="cursor:pointer">{{ m.snippetRows.length }} {{ m.snippetRows.length === 1 ? 'snippet' : 'snippets' }} read</summary>
      <div style="display:flex;flex-wrap:wrap;gap:5px;margin-top:6px">
        <button v-for="s in m.snippetRows" :key="s.key" data-test="ask-snippet" :data-semantic="String(s.semantic)" :title="s.tip" @click="emit('snippet', s)" style="display:flex;align-items:center;gap:4px;border:1px solid var(--om-border);background:transparent;font-family:var(--font-mono);font-size:.62rem;padding:1px 7px;border-radius:999px;color:var(--om-text-label);cursor:pointer">{{ s.label }}<span v-if="s.semantic" data-test="ask-semantic-marker" :class="'mdi ' + marker.icon" :title="marker.tip" :aria-label="marker.tip" style="color:var(--ai)"></span></button>
      </div>
    </details>
    <div v-if="m.foot || m.sentLogId || m.again.length" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
      <span v-if="m.foot" data-test="ask-footer" style="font-size:.62rem;color:var(--om-text-muted)">{{ m.foot }} · verify before acting</span>
      <button v-if="m.sentLogId" data-test="ask-what-was-sent" title="Open this request in Settings → What was sent" @click="emit('sent', m.sentLogId)" style="display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.62rem;color:var(--om-tone-blue-fg);cursor:pointer;text-decoration:underline"><span class="mdi mdi-shield-search"></span>What was sent</button>
      <span v-if="m.again.length" data-test="ask-again-row" style="display:flex;align-items:center;gap:5px;font-size:.62rem;color:var(--om-text-muted)">
        <span class="mdi mdi-compare-horizontal"></span>Ask again with…
        <button v-for="o in m.again" :key="o.mode" data-test="ask-again" :data-mode="o.mode" :title="'Re-run this question with ' + o.label + ' retrieval and compare the answers side by side'" @click="emit('again', o.mode)" style="border:1px solid var(--om-border);background:transparent;font-family:inherit;font-size:.62rem;padding:1px 8px;border-radius:999px;color:var(--om-text-label);cursor:pointer">{{ o.label }}</button>
      </span>
    </div>
  </div>
</template>
