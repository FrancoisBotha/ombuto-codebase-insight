<script setup>
// The Code Map Report tab (epic 26 §3 "Built-in tabs", FR-164, FR-165, FR-166):
// the run (provider, model, duration, commit, working tree state); the stale
// modules and, for an update run, the affected flows; what validation dropped
// or marked unverified, with reasons; unanchored flows, unverified step moves
// and weak or not-in-graph edges; the coverage list (high-reach entry points no
// flow covers); remaining unknowns; and the raw output of a failed run. All
// model text is rendered as text; paths open the file view.
import { computed } from 'vue';
import { reportView } from '../../lib/codemapTabsModel.js';
import { formatElapsed, shortSha } from '../../lib/codemapModel.js';
import CodeMapPath from './CodeMapPath.vue';
import CodeMapTag from './CodeMapTag.vue';

const props = defineProps({
  /** The latest ok map (CODEMAP_LATEST map). */
  row: { type: Object, default: null },
  /** A newer stored failed run (CODEMAP_LATEST failed). */
  failed: { type: Object, default: null },
  /** CODEMAP_STALE stale: { changed, added, removed }, or null. */
  stale: { type: Object, default: null },
  /** The failure the screen shows ({ code, message, rawOutput }), or null. */
  failure: { type: Object, default: null },
  /** The current or last run (CODEMAP_STATUS run), for a run that stored nothing. */
  run: { type: Object, default: null },
});

const r = computed(() => reportView({ row: props.row, failed: props.failed, stale: props.stale }));
const CLI_NAMES = { 'cli:claude': 'Claude Code', 'cli:gemini': 'Gemini CLI' };
const runInfo = computed(() => {
  const x = r.value.run;
  const run = props.failure?.source === 'run' || !x ? props.run : null;
  const provider = run?.provider ?? x?.provider ?? '';
  return {
    provider: CLI_NAMES[provider] ?? provider,
    model: run?.model ?? x?.model ?? '',
    duration: run?.elapsedMs ?? x?.durationMs ?? null,
    commit: shortSha(run?.commitSha ?? x?.commitSha ?? ''),
    dirty: (run?.worktreeDirty ?? x?.dirty) === true,
    mode: (run?.mode ?? x?.mode) === 'update' ? 'Update' : 'Full',
  };
});
const rawOutput = computed(() => props.failure?.rawOutput ?? r.value.failure?.rawOutput ?? null);
const hasMap = computed(() => Boolean(props.row));

const h = 'margin:0 0 4px;font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-label)';
const empty = 'margin:0;color:var(--om-text-muted)';
const list = 'margin:0;padding-left:18px;display:flex;flex-direction:column;gap:2px';
const reason = 'color:var(--om-text-muted)';
</script>

<template>
  <div data-cm-report style="display:flex;flex-direction:column;gap:14px">
    <section data-cm-report-section="run">
      <h3 :style="h">Run</h3>
      <dl style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0">
        <dt style="color:var(--om-text-muted)">Provider</dt><dd style="margin:0">{{ runInfo.provider || '—' }}</dd>
        <dt style="color:var(--om-text-muted)">Model</dt><dd style="margin:0">{{ runInfo.model || '—' }}</dd>
        <dt style="color:var(--om-text-muted)">Mode</dt><dd style="margin:0">{{ runInfo.mode }}</dd>
        <dt style="color:var(--om-text-muted)">Duration</dt><dd style="margin:0">{{ runInfo.duration != null ? formatElapsed(runInfo.duration) : '—' }}</dd>
        <dt style="color:var(--om-text-muted)">Commit</dt><dd style="margin:0;font-family:var(--font-mono)">{{ runInfo.commit || '—' }}</dd>
        <dt style="color:var(--om-text-muted)">Working tree</dt><dd style="margin:0">{{ runInfo.dirty ? 'Modified (the map was generated from uncommitted changes or a different HEAD)' : 'Clean' }}</dd>
        <template v-if="hasMap && r.droppedCount != null"><dt style="color:var(--om-text-muted)">Dropped by validation</dt><dd style="margin:0">{{ r.droppedCount }}</dd></template>
        <template v-if="r.html && !r.html.stored"><dt style="color:var(--om-text-muted)">Map HTML</dt><dd style="margin:0">{{ r.html.reason }}</dd></template>
      </dl>
    </section>

    <div v-if="failure" data-cm-report-error style="display:flex;flex-direction:column;gap:6px">
      <span style="font-weight:600;color:var(--om-danger)">Error ({{ failure.code }})</span>
      <span style="white-space:pre-wrap;word-break:break-word">{{ failure.message }}</span>
    </div>
    <section v-if="rawOutput" data-cm-report-section="raw">
      <h3 :style="h">Raw output of the failed run</h3>
      <pre style="margin:0;max-height:320px;overflow:auto;padding:8px 10px;border-radius:6px;border:1px solid var(--om-border);background:var(--om-surface);font-family:var(--font-mono);font-size:.7rem;white-space:pre-wrap;word-break:break-word">{{ rawOutput }}</pre>
    </section>

    <template v-if="hasMap">
      <p v-if="failure" style="margin:0;color:var(--om-text-muted)">The sections below are for the map shown, from the last run that succeeded.</p>

      <section data-cm-report-section="stale">
        <h3 :style="h">Stale modules</h3>
        <ul v-if="r.stale.length" :style="list"><li v-for="s in r.stale" :key="s.change + s.module"><CodeMapPath :text="s.module" /> <span :style="reason">{{ s.change }}</span></li></ul>
        <p v-else :style="empty">None: no module changed since the map.</p>
      </section>

      <section v-if="r.affectedFlows" data-cm-report-section="affected">
        <h3 :style="h">Affected flows (this update run)</h3>
        <ul v-if="r.affectedFlows.length" :style="list">
          <li v-for="f in r.affectedFlows" :key="f.id">{{ f.name }} <span :style="reason">· reaches</span> <template v-for="(p, i) in f.files" :key="p"><template v-if="i">, </template><CodeMapPath :text="p" /></template></li>
        </ul>
        <p v-else :style="empty">No previous flow reaches a changed file.</p>
      </section>

      <section data-cm-report-section="dropped">
        <h3 :style="h">Dropped by validation</h3>
        <ul v-if="r.dropped.length" :style="list"><li v-for="(d, i) in r.dropped" :key="i">{{ d.what }}: <span style="font-family:var(--font-mono)">{{ d.label }}</span> <span :style="reason">· {{ d.reason }}</span></li></ul>
        <p v-else :style="empty">Nothing was dropped.</p>
      </section>

      <section data-cm-report-section="unverified">
        <h3 :style="h">Unverified evidence</h3>
        <ul v-if="r.unverified.length" :style="list"><li v-for="(u, i) in r.unverified" :key="i"><span v-if="u.owner">{{ u.owner }}: </span><CodeMapPath :text="u.path" /> <span style="font-family:var(--font-mono)">{{ u.symbol }}</span> <span :style="reason">· {{ u.reason }}</span></li></ul>
        <p v-else :style="empty">All evidence was found in the analysed commit.</p>
      </section>

      <section data-cm-report-section="unanchored">
        <h3 :style="h">Unanchored flows <CodeMapTag kind="computed" /></h3>
        <ul v-if="r.unanchored.length" :style="list"><li v-for="u in r.unanchored" :key="u.flow">{{ u.flow }}<span v-if="u.entryPoint" style="font-family:var(--font-mono)"> ({{ u.entryPoint }})</span> <span :style="reason">· {{ u.reason }}</span></li></ul>
        <p v-else :style="empty">Every flow starts at a computed entry point.</p>
      </section>

      <section data-cm-report-section="moves">
        <h3 :style="h">Step moves not strong <CodeMapTag kind="computed" /></h3>
        <ul v-if="r.moves.length" :style="list"><li v-for="(m, i) in r.moves" :key="i">{{ m.flow }} step {{ m.step }}: <span style="font-family:var(--font-mono)">{{ m.label }}</span> <strong>{{ m.status }}</strong> <span :style="reason">· {{ m.reason }}</span></li></ul>
        <p v-else :style="empty">Every step move has a strong call path.</p>
        <p style="margin:4px 0 0;font-size:.7rem;color:var(--om-text-muted)">Unverified means not found in the static graph, not wrong: dependency injection, events and dynamic calls are invisible to it.</p>
      </section>

      <section data-cm-report-section="edges">
        <h3 :style="h">Weak and not-in-graph edges <CodeMapTag kind="computed" /></h3>
        <ul v-if="r.edges.length" :style="list"><li v-for="(e, i) in r.edges" :key="i"><span style="font-family:var(--font-mono)">{{ e.label }}</span> ({{ e.type }}) <strong>{{ e.status }}</strong> <span :style="reason">· {{ e.reason }}</span></li></ul>
        <p v-else :style="empty">Every calls and imports edge is in the graph.</p>
      </section>

      <section data-cm-report-section="coverage">
        <h3 :style="h">Coverage: high-reach entry points no flow covers <CodeMapTag kind="computed" /></h3>
        <ul v-if="r.coverage.uncovered.length" :style="list">
          <li v-for="e in r.coverage.uncovered" :key="e.entryId">{{ e.kindLabel }} <strong>{{ e.label }}</strong> · <CodeMapPath :text="e.path" :line="e.line" /><template v-if="e.line">:{{ e.line }}</template> <span :style="reason">· reaches {{ e.reachFiles }} files</span></li>
        </ul>
        <p v-else :style="empty">The flows cover the {{ r.coverage.considered ?? 0 }} entry points with the highest reach.</p>
      </section>

      <section data-cm-report-section="unknowns">
        <h3 :style="h">Remaining unknowns</h3>
        <ul v-if="r.unknowns.length" :style="list"><li v-for="(u, i) in r.unknowns" :key="i"><span style="font-family:var(--font-mono)">{{ u.label }}</span> ({{ u.type }}) <span :style="reason">· {{ u.reason }}</span></li></ul>
        <p v-else :style="empty">No edge is left without verified evidence.</p>
      </section>
    </template>
  </div>
</template>
