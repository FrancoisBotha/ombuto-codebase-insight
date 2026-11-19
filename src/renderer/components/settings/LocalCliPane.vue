<script setup>
// Settings → LLM Provider → Local CLI (epic 13 FR-082..FR-084; LCLI-006).
// - Detected CLIs (FR-082): name, path, version and signed-in status from
//   main's detection. A missing CLI is greyed out, cannot be selected and
//   shows its install command. Selecting one is saved in main (cli:select).
// - Command template (FR-083): the selected CLI's argument array, edited as
//   one line (lib/localCliModel.js), saved or reset to the default in main,
//   which validates it; its error is shown under the field. With bypass on the
//   field edits the bypass template, the one that then runs.
// - Test: a guarded run of the selected CLI with a fixed trivial prompt.
// - "Let the CLI read the repo directly (bypasses guardrails)" (FR-084): off
//   by default; when on, a yellow warning says the guard is bypassed and every
//   request is logged.
// "Use This Provider" is the Settings header button (the existing provider
// flow); the pane reports the selection ('selected') and the bypass state
// ('bypass') so the header and the "Sent per request" panel can follow them.
// Real data: no Prototype banner.
import { computed, ref } from 'vue';
import { fetchDetectedClis, fetchCliSettings, selectCli, saveCliTemplate, resetCliTemplate, saveCliBypass, testCli } from '../../data/insightData.js';
import { CLI_VENDORS, formatCliTemplate, parseCliTemplate, signedInLabel, secondsText } from '../../lib/localCliModel.js';
import OmButton from '../ds/OmButton.vue';

const emit = defineEmits(['selected', 'bypass']);

const clis = ref([]);
const detectError = ref('');
const detecting = ref(false);
const settings = ref(null);
const selected = ref('cli:claude');
const bypass = ref(false);
const templateText = ref('');
const templateError = ref('');
const templateSaving = ref(false);
const templateSaved = ref(false);
const testing = ref(false);
const testResult = ref(null);
const bypassSaving = ref(false);

const selectedCli = computed(() => clis.value.find((c) => c.id === selected.value) ?? null);
const selectedInstalled = computed(() => selectedCli.value?.installed === true);
const selectedName = computed(() => selectedCli.value?.displayName ?? selected.value.replace(/^cli:/, ''));
const template = computed(() => settings.value?.templates?.[selected.value] ?? null);
const isDefault = computed(() => (bypass.value ? template.value?.bypassIsDefault : template.value?.isDefault) !== false);
const vendor = computed(() => CLI_VENDORS[selected.value] ?? 'its provider');

function showTemplate() {
  const t = template.value;
  templateText.value = formatCliTemplate(bypass.value ? t?.bypassArgs : t?.args);
  templateError.value = '';
  templateSaved.value = false;
}

function emitSelected() {
  emit('selected', { id: selected.value, installed: selectedInstalled.value, displayName: selectedName.value });
}

function applySettings(next) {
  if (!next) return;
  settings.value = next;
  if (typeof next.selected === 'string') selected.value = next.selected;
  if (typeof next.bypass === 'boolean') bypass.value = next.bypass;
  showTemplate();
}

async function detect(refresh = false) {
  detecting.value = true;
  try {
    const res = await fetchDetectedClis(refresh ? { refresh: true } : undefined);
    if (res?.ok) {
      clis.value = Array.isArray(res.clis) ? res.clis : [];
      detectError.value = '';
    } else {
      detectError.value = res?.message || 'The local CLIs could not be detected.';
    }
  } finally {
    detecting.value = false;
  }
}

async function load() {
  const [, s] = await Promise.all([detect(), fetchCliSettings()]);
  applySettings(s);
  emitSelected();
  emit('bypass', bypass.value);
}
load();

async function pick(cli) {
  if (!cli.installed || cli.id === selected.value) return;
  const res = await selectCli(cli.id);
  if (!res?.ok) {
    detectError.value = res?.message || 'Could not select the CLI.';
    return;
  }
  testResult.value = null;
  applySettings(res.settings ?? { ...settings.value, selected: cli.id });
  emitSelected();
}

async function saveTemplate() {
  if (templateSaving.value) return;
  const parsed = parseCliTemplate(templateText.value);
  if (!parsed.ok) {
    templateError.value = parsed.message;
    return;
  }
  templateSaving.value = true;
  try {
    const res = await saveCliTemplate(selected.value, parsed.args, { bypass: bypass.value });
    if (!res?.ok) {
      templateError.value = res?.message || 'The command template is not valid.';
      return;
    }
    applySettings(res.settings);
    templateSaved.value = true;
  } finally {
    templateSaving.value = false;
  }
}

async function resetTemplate() {
  if (templateSaving.value) return;
  templateSaving.value = true;
  try {
    const res = await resetCliTemplate(selected.value, { bypass: bypass.value });
    if (!res?.ok) {
      templateError.value = res?.message || 'Could not reset the command template.';
      return;
    }
    applySettings(res.settings);
  } finally {
    templateSaving.value = false;
  }
}

async function runTest() {
  if (testing.value || !selectedInstalled.value) return;
  testing.value = true;
  testResult.value = null;
  try {
    const res = await testCli(selected.value);
    testResult.value = res?.ok
      ? { ok: true, message: `${res.model || selectedName.value} responded in ${secondsText(res.durationMs)}`, reply: String(res.text ?? '').trim() }
      : { ok: false, message: res?.message || 'The CLI test failed.' };
  } finally {
    testing.value = false;
  }
}

async function toggleBypass() {
  if (bypassSaving.value) return;
  bypassSaving.value = true;
  try {
    const res = await saveCliBypass(!bypass.value);
    if (!res?.ok) {
      templateError.value = res?.message || 'Could not change "Let the CLI read the repo directly".';
      return;
    }
    bypass.value = res.bypass === true;
    if (settings.value) settings.value = { ...settings.value, bypass: bypass.value };
    showTemplate();
    emit('bypass', bypass.value);
  } finally {
    bypassSaving.value = false;
  }
}

const onTemplate = (e) => { templateText.value = e.target.value; templateError.value = ''; templateSaved.value = false; };

function rowView(c) {
  const on = c.id === selected.value;
  return {
    radio: on ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank',
    rfg: on ? 'var(--om-mint)' : 'var(--om-text-muted)',
    style: {
      display: 'flex', alignItems: 'center', gap: '10px', padding: '9px 12px', borderRadius: '6px',
      border: '1px solid ' + (on ? 'var(--om-mint)' : 'var(--om-border)'), background: on ? 'var(--om-mint-tint)' : 'transparent',
      opacity: c.installed ? 1 : 0.5, cursor: c.installed ? 'pointer' : 'not-allowed',
    },
    signFg: c.signedIn === true ? 'var(--om-success)' : c.signedIn === false ? 'var(--om-tone-yellow-fg)' : 'var(--om-text-muted)',
  };
}
const rows = computed(() => clis.value.map((c) => ({ c, v: rowView(c), on: c.id === selected.value })));

const toggleStyle = computed(() => ({ width: '34px', height: '18px', borderRadius: '999px', background: bypass.value ? 'var(--om-tone-yellow-fg)' : 'var(--om-gray-500)', position: 'relative', cursor: 'pointer', flexShrink: 0 }));
const knobStyle = computed(() => ({ position: 'absolute', top: '2px', left: bypass.value ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' }));
const label = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const yellow = 'display:flex;gap:8px;padding:8px 12px;border-radius:6px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);font-size:.72rem;line-height:1.45';
</script>

<template>
  <div data-local-cli-pane style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:14px;display:flex;flex-direction:column;gap:12px">
    <div style="display:flex;align-items:flex-start;gap:10px">
      <div style="flex:1;display:flex;flex-direction:column;gap:3px;min-width:0"><span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Detected CLIs</span><span style="font-size:.74rem;color:var(--om-text-muted);line-height:1.45">Runs the CLI non-interactively. No API key is stored here — the CLI uses its own login and billing.</span></div>
      <OmButton data-cli-detect variant="secondary" icon="refresh" :disabled="detecting" @click="detect(true)">Detect Again</OmButton>
    </div>
    <div role="radiogroup" aria-label="Local CLI" style="display:flex;flex-direction:column;gap:6px">
      <div v-for="r in rows" :key="r.c.id" :data-cli-row="r.c.id" :data-installed="String(r.c.installed === true)" role="radio" :aria-checked="String(r.on)" :aria-disabled="String(r.c.installed !== true)" :style="r.v.style" @click="pick(r.c)">
        <span :class="'mdi ' + r.v.radio" :style="{ color: r.v.rfg, fontSize: '1rem' }"></span>
        <span data-cli-name style="font-size:.82rem;font-weight:500;color:var(--om-text-strong);width:110px">{{ r.c.displayName }}</span>
        <template v-if="r.c.installed">
          <span data-cli-path :title="r.c.path" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.c.path }}</span>
          <span data-cli-version style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-value)">{{ r.c.version ? 'v' + r.c.version : 'version unknown' }}</span>
          <span data-cli-signin :style="{ fontSize: '.7rem', color: r.v.signFg }">{{ signedInLabel(r.c.signedIn) }}</span>
        </template>
        <template v-else>
          <span style="flex:1;font-size:.7rem;color:var(--om-text-muted)">Not found on PATH</span>
          <span data-cli-install style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);user-select:all">{{ r.c.installCommand }}</span>
        </template>
      </div>
      <span v-if="detectError" data-cli-detect-error style="font-size:.72rem;color:var(--om-danger, var(--om-tone-red-fg))">{{ detectError }}</span>
    </div>

    <div style="display:flex;flex-direction:column;gap:4px">
      <span :style="label">{{ bypass ? 'Command (bypass mode)' : 'Command' }}</span>
      <div style="display:flex;align-items:center;gap:8px">
        <span style="font-family:var(--font-mono);font-size:.74rem;color:var(--om-text-muted)">{{ selectedCli?.cliId ?? selected.replace(/^cli:/, '') }}</span>
        <input data-cli-template-input class="om-input" :value="templateText" @input="onTemplate" spellcheck="false" aria-label="Command template" style="flex:1;min-width:0;font-family:var(--font-mono);font-size:.74rem">
        <OmButton data-cli-template-save variant="secondary" icon="content-save-outline" :disabled="templateSaving" @click="saveTemplate">Save</OmButton>
        <OmButton data-cli-template-reset variant="secondary" icon="restore" :disabled="templateSaving || isDefault" @click="resetTemplate">Reset to Default</OmButton>
        <OmButton data-cli-test variant="secondary" icon="console" :disabled="testing || !selectedInstalled" @click="runTest">{{ testing ? 'Testing…' : 'Test' }}</OmButton>
      </div>
      <span v-if="templateError" data-cli-template-error role="alert" style="font-size:.72rem;color:var(--om-danger, var(--om-tone-red-fg))">{{ templateError }}</span>
      <span v-else-if="templateSaved" data-cli-template-saved style="font-size:.7rem;color:var(--om-success)">Saved.</span>
      <span style="font-size:.68rem;color:var(--om-text-muted);line-height:1.45">Arguments passed to the CLI as a list, without a shell. Quote an argument that contains spaces.</span>
    </div>

    <div v-if="testResult" data-cli-test-result :data-ok="String(testResult.ok)" :style="{ display: 'flex', flexDirection: 'column', gap: '4px', padding: '8px 12px', borderRadius: '6px', fontSize: '.72rem', lineHeight: 1.45, background: testResult.ok ? 'var(--om-mint-tint)' : 'var(--om-tone-red-bg)', color: testResult.ok ? 'var(--om-text)' : 'var(--om-tone-red-fg)' }">
      <span style="display:flex;align-items:center;gap:6px"><span :class="'mdi ' + (testResult.ok ? 'mdi-check-circle-outline' : 'mdi-alert-circle-outline')"></span>{{ testResult.message }}</span>
      <span v-if="testResult.ok && testResult.reply" data-cli-test-reply style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-value);white-space:pre-wrap">Reply: {{ testResult.reply }}</span>
    </div>

    <div data-cli-bypass style="display:flex;align-items:center;gap:10px">
      <span style="flex:1;font-size:.8rem;color:var(--om-text)">Let the CLI read the repo directly (bypasses guardrails)</span>
      <div data-cli-bypass-toggle role="switch" :aria-checked="String(bypass)" aria-label="Let the CLI read the repo directly (bypasses guardrails)" @click="toggleBypass" :style="toggleStyle"><div :style="knobStyle"></div></div>
    </div>
    <div v-if="bypass" data-cli-bypass-warning role="alert" :style="yellow"><span class="mdi mdi-shield-off-outline"></span><span>Guardrails are bypassed: the CLI reads files in this repository directly with read-only tools, and the outbound guard does not check what it sends. Every request is logged in "What was sent" as bypassed.</span></div>

    <div data-cli-note :style="yellow"><span class="mdi mdi-alert-outline"></span><span>The CLI runs locally but sends prompts to its own provider ({{ vendor }}), under your existing CLI login. With guardrails on it gets no tools and only the guarded snippets.</span></div>
  </div>
</template>
