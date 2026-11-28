// Labelling round 1 (XLAP-018), callee-never-rejects: the repo's own data
// seam, like src/renderer/data/insightData.js. These exports catch their own
// failures and resolve to a fallback, so awaiting them never rejects.
const bridge = () => globalThis.bridge ?? null;

async function call(name, args, fallback) {
  const fn = bridge()?.[name];
  if (typeof fn !== 'function') return fallback;
  try {
    return (await fn(...args)) ?? fallback;
  } catch (err) {
    return fallback;
  }
}

/** Resolves to the saved settings, or null on any failure. */
export const saveSettings = (patch) => call('save', [patch], null);

/** Resolves to the score, or null: the rejection handler turns a failure into null. */
export const getScore = (id) => {
  const score = bridge()?.score;
  if (typeof score !== 'function') return Promise.resolve(null);
  return Promise.resolve(score(id)).then((r) => r ?? null, () => null);
};

export async function setKey(provider, key) {
  try {
    await bridge().setKey(provider, key);
    return true;
  } catch {
    return false;
  }
}

/** Resolves to the preferences object, or null: the call in the condition isn't returned. */
export async function getPrefs(id) {
  const api = bridge()?.settings;
  if (typeof api?.prefs !== 'function') return null;
  try {
    const value = await api.prefs(id);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

// These two can reject: nothing catches the bridge's failure.
export async function loadRun(id) {
  const res = await bridge().run(id);
  return res;
}

export const listRuns = () => bridge().runs();
