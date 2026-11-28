<script>
/** Pending re-analysis per repo store instance (one per app session / test pinia). */
const PENDING = new WeakMap();
</script>

<script setup>
// Repository Settings → Contributors (epic 46 FR-228, AUTHID-010): the
// identities the last Transform resolved (metric_author, read through
// settings.authorIdentities, AUTHID-009), each with its name, kind badge,
// commit count and member records with the rule that merged each. The user
// can accept or dismiss a suggested merge (same multi-word name, different
// emails), merge two or more selected identities, split a record out of an
// identity and set its kind to human, bot or agent. Every change is saved as
// the repo's author alias list (lib/contributorsModel.js) and applies from
// the next analysis, so the section then says "Re-analyse to apply" with a
// button that emits `reanalyse` (the parent runs the refresh).
//
// Privacy (FR-229, NFR-081): this is the only screen that shows email
// addresses. The identities read is used only here; nothing passes it to an
// AI provider, a report or an MCP tool.
import { computed, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import { getAuthorIdentities, saveAuthorAliases } from '../../data/insightData.js';
import {
  KIND_OPTIONS, kindBadge, mergeRuleLabel, mergeIdentities, splitMember, setIdentityKind,
  visibleSuggestions, loadDismissedSuggestions, dismissSuggestion,
} from '../../lib/contributorsModel.js';
import OmButton from '../ds/OmButton.vue';

const emit = defineEmits(['reanalyse']);
const store = useInsightStore();
const repoStore = useRepoStore();

const HEADING_STYLE = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
const HELP =
  'Records that share an email, a .mailmap entry or a GitHub noreply account are merged automatically. Merge people who used different emails, split a record that was merged by mistake, and mark bots and AI agents so they are never counted as owners. Email addresses are shown only here.';
const KIND_LABELS = { human: 'Human', bot: 'Bot', agent: 'AI agent' };

// Saved-but-not-applied changes, per repo store (so per app session), as the
// repo's analysedAt when the change was saved: pending until a new analysis.
const pendingByStore = PENDING;

const identities = ref([]);
const suggestions = ref([]);
const aliases = ref([]);
const dismissed = ref(new Set());
const selected = ref(new Set());
const error = ref(null);
const saving = ref(false);
const loaded = ref(false);
const hasRepo = computed(() => !!repoStore.repo);
const repoId = computed(() => repoStore.repo?.repoId ?? null);

function pendingMap() {
  let map = pendingByStore.get(repoStore);
  if (!map) {
    map = new Map();
    pendingByStore.set(repoStore, map);
  }
  return map;
}
const pendingTick = ref(0);
const analysedAt = () => repoStore.info?.analysedAt ?? null;
const pending = computed(() => {
  void pendingTick.value;
  const id = repoId.value;
  if (!id) return false;
  const map = pendingMap();
  return map.has(id) && map.get(id) === analysedAt();
});

async function load() {
  const id = repoId.value;
  error.value = null;
  selected.value = new Set();
  loaded.value = false;
  if (!id) {
    identities.value = [];
    suggestions.value = [];
    aliases.value = [];
    dismissed.value = new Set();
    return;
  }
  const data = await getAuthorIdentities();
  if (repoId.value !== id) return;
  identities.value = Array.isArray(data?.identities) ? data.identities : [];
  suggestions.value = Array.isArray(data?.suggestions) ? data.suggestions : [];
  aliases.value = Array.isArray(data?.aliases) ? data.aliases : [];
  dismissed.value = loadDismissedSuggestions(id);
  loaded.value = true;
}
watch(repoId, load, { immediate: true });

const shownSuggestions = computed(() => visibleSuggestions(suggestions.value, identities.value, aliases.value, dismissed.value));
const selectedIdentities = computed(() => identities.value.filter((i) => selected.value.has(i.identityId)));

/** Saves the next alias list; on success marks the change pending and toasts the re-analyse offer. */
async function save(next) {
  if (!hasRepo.value || saving.value) return false;
  saving.value = true;
  error.value = null;
  try {
    const result = await saveAuthorAliases(next);
    if (!result?.ok) {
      error.value = result?.message || 'Could not save the contributor change.';
      return false;
    }
    aliases.value = Array.isArray(result.aliases) ? result.aliases : next;
    pendingMap().set(repoId.value, analysedAt());
    pendingTick.value++;
  } finally {
    saving.value = false;
  }
  store.toast('Contributors saved · re-analyse to apply', { label: 'Re-analyse now', run: () => emit('reanalyse') });
  return true;
}

function toggleSelected(identityId, on) {
  const next = new Set(selected.value);
  if (on) next.add(identityId);
  else next.delete(identityId);
  selected.value = next;
}
const onSelect = (identityId, e) => toggleSelected(identityId, !!e.target.checked);

async function mergeSelected() {
  if (selectedIdentities.value.length < 2) return;
  if (await save(mergeIdentities(aliases.value, selectedIdentities.value))) selected.value = new Set();
}
const acceptSuggestion = (s) => save(mergeIdentities(aliases.value, s.identities));
function dismiss(s) {
  if (!repoId.value) return;
  dismissed.value = dismissSuggestion(repoId.value, s);
}
const split = (identity, member) => save(splitMember(aliases.value, identity, member));
function onKind(identity, e) {
  const kind = e.target.value;
  if (!KIND_OPTIONS.includes(kind) || kind === identity.kind) return;
  save(setIdentityKind(aliases.value, identity, kind));
}

const fmt = (n) => (Number.isFinite(n) ? n.toLocaleString('en-US') : '0');
const commits = (n) => `${fmt(n)} commit${n === 1 ? '' : 's'}`;
const badgeStyle = (kind) => {
  const b = kindBadge(kind);
  return { fontSize: '.62rem', fontWeight: 600, padding: '1px 6px', borderRadius: '999px', background: b.bg, color: b.fg, whiteSpace: 'nowrap' };
};
</script>

<template>
  <div data-contributors style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:12px 14px;display:flex;flex-direction:column;gap:8px">
      <span data-repo-settings-heading :style="HEADING_STYLE">Contributors</span>
      <span v-if="!hasRepo" style="font-size:.72rem;color:var(--om-text-muted)">Open a repository to review its contributors.</span>
      <span v-else-if="loaded && !identities.length" data-contributors-empty style="font-size:.72rem;color:var(--om-text-muted)">No contributors yet. This repository has no analysed commit history; analyse a repository with commits to review who wrote it.</span>
      <template v-else-if="identities.length">
        <span data-contributors-help style="font-size:.66rem;color:var(--om-text-muted);line-height:1.45">{{ HELP }}</span>

        <div v-if="shownSuggestions.length" data-contributors-suggestions style="display:flex;flex-direction:column;gap:6px">
          <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Suggested merges</span>
          <div v-for="s in shownSuggestions" :key="s.key" data-contributor-suggestion :data-name="s.name" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:4px;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg)">
            <span class="mdi mdi-account-multiple-plus-outline"></span>
            <span style="flex:1;min-width:0;font-size:.74rem">
              <strong>{{ s.name }}</strong> appears as {{ s.identities.length }} contributors with different emails
              ({{ s.identities.map((i) => commits(i.commitCount)).join(', ') }}).
            </span>
            <OmButton data-contributor-suggestion-merge variant="secondary" icon="merge" :disabled="saving" @click="acceptSuggestion(s)">Merge</OmButton>
            <OmButton data-contributor-suggestion-dismiss variant="secondary" :disabled="saving" @click="dismiss(s)">Dismiss</OmButton>
          </div>
        </div>

        <div style="display:flex;align-items:center;gap:8px">
          <span style="flex:1;font-size:.72rem;color:var(--om-text-muted)">{{ identities.length }} contributor{{ identities.length === 1 ? '' : 's' }}. Select two or more to merge them.</span>
          <OmButton data-contributors-merge-selected variant="secondary" icon="merge" :disabled="saving || selectedIdentities.length < 2" @click="mergeSelected">Merge selected{{ selectedIdentities.length >= 2 ? ` (${selectedIdentities.length})` : '' }}</OmButton>
        </div>

        <div data-contributors-list style="display:flex;flex-direction:column;gap:6px;max-height:480px;overflow:auto">
          <div v-for="i in identities" :key="i.identityId" :data-contributor-identity="i.identityId" :data-kind="i.kind" style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;border-radius:4px;background:var(--om-inset)">
            <div style="display:flex;align-items:center;gap:8px">
              <input data-contributor-select type="checkbox" :checked="selected.has(i.identityId)" :disabled="saving" :aria-label="'Select ' + i.displayName" @change="onSelect(i.identityId, $event)">
              <span data-contributor-name style="font-size:.78rem;font-weight:600;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="i.displayName">{{ i.displayName }}</span>
              <span data-contributor-kind :style="badgeStyle(i.kind)">{{ kindBadge(i.kind).label }}</span>
              <span data-contributor-commits style="flex:1;font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ commits(i.commitCount) }}</span>
              <select data-contributor-kind-select class="om-input" :value="i.kind" :disabled="saving" :aria-label="'Kind of ' + i.displayName" @change="onKind(i, $event)" style="font-size:.7rem;padding:1px 4px">
                <option v-for="k in KIND_OPTIONS" :key="k" :value="k">{{ KIND_LABELS[k] }}</option>
              </select>
            </div>
            <div v-for="mb in i.members" :key="mb.authorId" data-contributor-member :data-author-id="mb.authorId" style="display:flex;align-items:center;gap:8px;padding-left:22px;font-size:.7rem;color:var(--om-text)">
              <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:180px" :title="mb.name">{{ mb.name }}</span>
              <span data-contributor-member-email style="flex:1;min-width:0;font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="mb.email">{{ mb.email }}</span>
              <span data-contributor-member-rule style="font-size:.62rem;padding:1px 6px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg);white-space:nowrap">{{ mergeRuleLabel(mb.mergeRule) }}</span>
              <span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);white-space:nowrap">{{ fmt(mb.commitCount) }}</span>
              <button v-if="i.members.length > 1" data-contributor-member-split type="button" class="om-ghost-icon" :disabled="saving" :title="'Split ' + mb.name + ' out'" :aria-label="'Split ' + mb.name + ' out'" @click="split(i, mb)" style="color:var(--om-text-muted);font-size:.8rem;padding:0 2px"><span class="mdi mdi-call-split"></span></button>
            </div>
          </div>
        </div>
      </template>

      <span v-if="error" data-contributors-error style="font-size:.68rem;color:var(--om-danger)">{{ error }}</span>
      <div v-if="hasRepo && pending" data-contributors-pending style="display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:6px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg);font-size:.74rem">
        <span class="mdi mdi-information-outline"></span><span style="flex:1">Re-analyse to apply</span>
        <OmButton data-contributors-reanalyse variant="secondary" icon="refresh" :disabled="repoStore.busy" @click="emit('reanalyse')">Re-analyse now</OmButton>
      </div>
    </div>
  </div>
</template>
