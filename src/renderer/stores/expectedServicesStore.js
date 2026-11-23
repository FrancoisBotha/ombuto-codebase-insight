// Expected external services (epic 35 §3, EGRS-006): the open repo's
// allowlist, shared by the External Service Calls screen (Mark as expected,
// un-mark) and the Repository Settings card, so a change made in one shows in
// the other. Main owns and validates the list (EGRS-004); `version` goes up on
// every saved change so views can re-run their egress:* queries, which apply
// the allowlist at query time (no re-run needed).
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { fetchEgressAllowlist, addExpectedService, removeExpectedService } from '../data/insightData.js';

export const useExpectedServicesStore = defineStore('expectedServices', () => {
  const entries = ref([]);
  const version = ref(0);
  const saving = ref(false);
  let seq = 0;

  /** Reads the open repo's list from main. */
  async function load() {
    const s = ++seq;
    const list = await fetchEgressAllowlist();
    if (s !== seq) return;
    entries.value = Array.isArray(list) ? list : [];
  }

  /** Runs an add or remove; resolves to null on success or the error message. */
  async function change(op, entry, fallback) {
    saving.value = true;
    try {
      const result = await op(entry);
      if (!result?.ok) return result?.message || fallback;
      seq++; // a load still in flight is older than this answer
      entries.value = Array.isArray(result.entries) ? result.entries : entries.value;
      version.value++;
      return null;
    } finally {
      saving.value = false;
    }
  }

  const add = (entry) => change(addExpectedService, entry, 'Could not add the expected service.');
  const remove = (entry) => change(removeExpectedService, entry, 'Could not remove the expected service.');

  return { entries, version, saving, load, add, remove };
});
