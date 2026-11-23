// Navigation history for the insight store (epic 23 FR-156, FR-157).
//
// Every go() records an entry: the screen plus its *location state*, the
// keys that describe what is selected on that screen. Back and Forward
// restore an entry under browser rules (see insightStore.js).
//
// LOCATION_KEYS is explicit and has one entry per screen id. When a screen
// adds state that describes "where the user is" on it (a selection, a tab, a
// filter), add the key here. A test (tests/unit/renderer/navHistory.test.js)
// fails if a screen the app renders has no entry.
import { EXPLAIN_REQUEST } from '../lib/explainModel.js';

/** Location-state keys per screen id. Screens without location state map to []. */
export const LOCATION_KEYS = Object.freeze({
  welcome: [],
  indexing: [],
  overview: [],
  inventory: ['unitLang'],
  architecture: ['arch', 'node', 'c4sel'],
  complexity: ['cxSel', 'cxF'],
  quality: ['qtab'],
  deps: ['depTab', 'depQ', 'depFilter', 'sortKey', 'sortDir'],
  security: ['secF', 'secSel'],
  external: ['egSel', 'egTab', 'egF'],
  hotspots: ['sel', 'metric', 'explain', 'hsSort', 'hsChoke'],
  history: ['gsel', 'gfocus'],
  ask: [],
  diagrams: ['diagram', 'dtab', 'dgOpen'],
  codemap: ['cmTab', 'cmNode', 'cmFlow'],
  file: ['fsel', 'ftab', 'fhl', 'fview'],
  report: [],
  settings: ['ptab', 'stab'],
  'repo-settings': [],
});

/**
 * One-shot and transient keys. Never stored in an entry, so Back and Forward
 * never resubmit a prefilled Ask question, re-show a toast or reopen a panel.
 */
export const TRANSIENT_KEYS = Object.freeze(['askPrefill', 'toast', 'toastAction', 'pal', 'exportOpen', 'copied']);

/** At most this many entries; the oldest drop off. */
export const HISTORY_LIMIT = 50;

/**
 * Location values that are one-shot requests rather than a place: a pending
 * "explain this hotspot" request would re-run the AI call if it were replayed,
 * so it is stored as the idle state.
 */
function settle(key, value) {
  if (key === 'explain' && value === EXPLAIN_REQUEST) return 'idle';
  return value;
}

/** The location state of `screen` read from the store `state` (a plain copy). */
export function pickLocation(screen, state) {
  const keys = LOCATION_KEYS[screen] || [];
  const loc = {};
  for (const k of keys) {
    if (TRANSIENT_KEYS.includes(k)) continue;
    const v = settle(k, state[k]);
    loc[k] = copy(v);
  }
  return loc;
}

/** True when two entries describe the same place. */
export function sameEntry(a, b) {
  if (!a || !b || a.screen !== b.screen) return false;
  const keys = LOCATION_KEYS[a.screen] || [];
  return keys.every((k) => JSON.stringify(a.loc[k]) === JSON.stringify(b.loc[k]));
}

// Reactive proxies cannot be structuredClone'd; a JSON round trip copies the
// plain data (location state is plain data: strings, numbers, small objects).
function copy(v) {
  return v !== null && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v;
}
