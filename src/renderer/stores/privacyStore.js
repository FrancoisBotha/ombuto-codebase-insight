// The active privacy mode (epic 11 GUARD-007, FR-075), read from main
// (PRIVACY_MODE_GET) and kept current by PRIVACY_MODE_EVENT, which main sends
// to every window whenever the provider or the Ollama endpoint changes. The
// title-bar badge and Settings' "Sent per request" / "Never sent" panels read it.
import { defineStore } from 'pinia';
import { ref } from 'vue';
import { fetchPrivacyMode, onPrivacyModeChange } from '../data/insightData.js';

const valid = (m) => m && typeof m === 'object' && typeof m.mode === 'string';

export const usePrivacyStore = defineStore('privacy', () => {
  /** main's { mode, label, remote, provider, model }, or null before it answers. */
  const mode = ref(null);
  let unsub = null;
  let users = 0;

  const set = (m) => {
    if (valid(m)) mode.value = m;
  };

  async function refresh() {
    set(await fetchPrivacyMode());
    return mode.value;
  }

  /** Subscribes (once, shared by every caller) and reads the current mode. */
  function start() {
    users += 1;
    if (!unsub) unsub = onPrivacyModeChange(set);
    return refresh();
  }

  /** Releases one start(); the subscription ends with the last one. */
  function stop() {
    users = Math.max(0, users - 1);
    if (users === 0) {
      unsub?.();
      unsub = null;
    }
  }

  return { mode, start, stop, refresh };
});
