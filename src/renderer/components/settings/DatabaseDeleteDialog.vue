<script setup>
import { computed, ref } from 'vue';
import ExternalLinkDialog from '../ExternalLinkDialog.vue';
import OmButton from '../ds/OmButton.vue';
import { useRepoStore } from '../../stores/repoStore.js';
import { formatDatabaseSize, repositoryName } from '../../lib/databasesModel.js';

const props = defineProps({
  repository: { type: Object, required: true },
  action: { type: String, default: 'forget' },
});
const emit = defineEmits(['cancel', 'deleted']);
const repoStore = useRepoStore();
const busy = ref(false);
const error = ref('');
const running = computed(() => props.repository.isRunning || (repoStore.repo?.repoId === props.repository.repoId && repoStore.inFlight));
const open = computed(() => props.repository.isOpen || repoStore.repo?.repoId === props.repository.repoId);
const verb = computed(() => props.action === 'delete' || props.repository.tracked === false ? 'Delete' : 'Forget');
const title = computed(() => props.action === 'delete' ? 'Delete data' : props.repository.tracked === false ? 'Delete' : 'Forget repository');
function cancel() { if (!busy.value) emit('cancel'); }
async function confirm() {
  if (busy.value || running.value) return;
  busy.value = true;
  error.value = '';
  const result = await repoStore.remove(props.repository.repoId, props.action);
  busy.value = false;
  if (result?.ok) emit('deleted');
  else error.value = result?.message || 'Could not delete the repository data.';
}
</script>

<template>
  <ExternalLinkDialog :title="title" @cancel="cancel">
    <strong>{{ repositoryName(repository) }}</strong>
    <span style="font-family:var(--font-mono);overflow-wrap:anywhere">{{ repository.path || 'Repository path unavailable' }}</span>
    <span>Space to be freed: {{ formatDatabaseSize(repository.sizeBytes) }}</span>
    <span>The repository folder itself is not touched. Re-opening it analyses it from scratch.</span>
    <span v-if="open">This repository is currently open. Confirming closes it and returns to Welcome before deleting its data.</span>
    <template v-if="action === 'forget'">
      <span>The repository is removed from the recent list. These per-repo settings will be deleted:</span>
      <ul style="margin:0;padding-left:20px">
        <li>Exclusions (ignored paths)</li>
        <li>Ownership risks</li>
        <li>Entry points</li>
        <li>Analysis stages</li>
        <li>Repository preferences, including the title bar colour</li>
        <li>Egress allowlist (expected services)</li>
        <li>Security suppressions</li>
        <li>Report settings</li>
      </ul>
    </template>
    <span v-else>The repository's recent list and settings are kept.</span>
    <span v-if="running">Wait for the analysis to finish</span>
    <span v-if="error" role="alert" style="color:var(--om-danger)">{{ error }}</span>
    <template #actions>
      <OmButton data-delete-cancel variant="secondary" :disabled="busy" @click="cancel">Cancel</OmButton>
      <OmButton data-delete-confirm variant="danger" :disabled="busy || running" :title="running ? 'Wait for the analysis to finish' : undefined" @click="confirm">{{ verb }} {{ repositoryName(repository) }} · free {{ formatDatabaseSize(repository.sizeBytes) }}</OmButton>
    </template>
  </ExternalLinkDialog>
</template>
