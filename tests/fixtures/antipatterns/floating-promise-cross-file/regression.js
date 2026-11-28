// Labelling round 1 (XLAP-018), callee-never-rejects: each dropped call
// below starts a same-file async helper that awaits only wrappers.js exports
// that never reject (repoStore loadScore, the settings panes' save). No
// finding after Transform.
import { saveSettings, getScore, setKey, getPrefs } from './wrappers.js';

export function createStore(state) {
  async function loadScore() {
    const s = await getScore();
    state.score = s;
  }

  async function save(patch) {
    state.saving = true;
    try {
      const res = await saveSettings(patch);
      if (res) state.settings = res;
    } finally {
      state.saving = false;
    }
  }

  async function loadAll(list) {
    const scores = await Promise.all(list.map(async (e) => [e.id, await getScore(e.id)]));
    state.scores = Object.fromEntries(scores);
  }

  async function refresh() {
    await loadScore();
    await setKey('a', 'b');
  }

  async function loadColors(list) {
    const entries = await Promise.all(list.map(async (e) => [e.id, (await getPrefs(e.id))?.color ?? null]));
    state.colors = Object.fromEntries(entries);
  }

  async function saveKey(value) {
    const pending = setKey('p', value);
    state.input = '';
    const ok = await pending;
    if (!ok) state.error = 'Could not save the key.';
  }

  function open() {
    loadScore();
    save({ a: 1 });
    loadAll([]);
    refresh();
    loadColors([]);
    saveKey('k');
  }

  return { open };
}
