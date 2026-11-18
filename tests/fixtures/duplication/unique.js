// Duplication fixture (CQUAL-002): code that duplicates nothing in the other
// fixtures. Long enough to have fingerprints of its own.

export async function loadSettings(store, defaults) {
  const settings = { ...defaults };
  try {
    const raw = await store.read('settings.json');
    const parsed = JSON.parse(raw);
    Object.assign(settings, parsed);
  } catch (err) {
    if (err.code !== 'ENOENT') {
      throw err;
    }
  } finally {
    settings.loadedAt = Date.now();
  }
  return settings;
}

export function reduceEvents(events) {
  return events.reduce((acc, ev) => {
    acc[ev.kind] = (acc[ev.kind] ?? 0) + 1;
    return acc;
  }, {});
}
