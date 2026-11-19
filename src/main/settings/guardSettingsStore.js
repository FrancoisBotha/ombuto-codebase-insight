// Outbound guard settings (epic 11 GUARD-001, FR-072, FR-073), persisted in
// main with electron-store: the per-check actions (off / warn / redact /
// block; defaults secrets=redact, PII=warn, deny-list=block), the user's
// deny-list of terms and paths, and "Keep full sent text" (default off).
// Every getter validates what is stored and falls back to defaults on corrupt
// values; every setter validates first and stores nothing on bad input.
// `createGuardSettingsStore` takes any object with `get`/`set` so unit tests
// can use an in-memory store; `openGuardSettingsStore` wires electron-store.
import { GUARD_CHECKS, GUARD_ACTIONS, DEFAULT_GUARD_ACTIONS, resolveActions } from '../ai/guard/guard.js';
import { normalizeDenyPath } from '../ai/guard/denyList.js';

export const DEFAULT_KEEP_FULL_SENT_TEXT = false;
/** Upper bounds so a corrupt or hostile settings file cannot make the guard crawl. */
export const MAX_DENY_ENTRIES = 500;
export const MAX_DENY_ENTRY_LENGTH = 1000;

const ACTIONS_KEY = 'guardActions';
const TERMS_KEY = 'denyTerms';
const PATHS_KEY = 'denyPaths';
const KEEP_TEXT_KEY = 'keepFullSentText';

/** Trim, drop blanks and non-strings, de-duplicate case-insensitively (first spelling wins). */
function cleanList(values, normalize) {
  if (!Array.isArray(values)) return [];
  const seen = new Set();
  const out = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const item = normalize(v);
    if (!item || item.length > MAX_DENY_ENTRY_LENGTH) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= MAX_DENY_ENTRIES) break;
  }
  return out;
}

function validateList(values, label) {
  if (!Array.isArray(values)) throw new TypeError(`${label} must be an array of strings`);
  if (values.length > MAX_DENY_ENTRIES) throw new TypeError(`${label} can hold at most ${MAX_DENY_ENTRIES} entries`);
  for (const v of values) {
    if (typeof v !== 'string') throw new TypeError(`${label} must be an array of strings`);
    if (v.trim().length > MAX_DENY_ENTRY_LENGTH) {
      throw new TypeError(`${label} entries can be at most ${MAX_DENY_ENTRY_LENGTH} characters`);
    }
  }
}

const trimTerm = (v) => v.trim();

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 */
export function createGuardSettingsStore({ store } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createGuardSettingsStore needs a store with get(key, default) and set(key, value)');
  }

  const api = {
    /** { secrets, pii, denyList }; each falls back to its default when unset or corrupt. */
    getActions() {
      return resolveActions(store.get(ACTIONS_KEY, DEFAULT_GUARD_ACTIONS));
    },

    /** Sets one check's action and returns all actions; throws on an unknown check or action. */
    setAction(check, action) {
      return api.setActions({ [check]: action });
    },

    /** Sets several checks' actions at once; validates all before storing anything. */
    setActions(partial) {
      if (!partial || typeof partial !== 'object' || Array.isArray(partial)) {
        throw new TypeError('guard actions must be an object');
      }
      for (const [check, action] of Object.entries(partial)) {
        if (!GUARD_CHECKS.includes(check)) {
          throw new TypeError(`guard check must be one of ${GUARD_CHECKS.join(', ')}`);
        }
        if (!GUARD_ACTIONS.includes(action)) {
          throw new TypeError(`guard action must be one of ${GUARD_ACTIONS.join(', ')}`);
        }
      }
      const next = { ...api.getActions(), ...partial };
      store.set(ACTIONS_KEY, next);
      return { ...next };
    },

    /** The deny-listed terms (trimmed, unique, case-insensitive). */
    getDenyTerms() {
      return cleanList(store.get(TERMS_KEY, []), trimTerm);
    },

    /** Validates, cleans, stores and returns the deny-listed terms. */
    setDenyTerms(terms) {
      validateList(terms, 'deny-list terms');
      const clean = cleanList(terms, trimTerm);
      store.set(TERMS_KEY, clean);
      return [...clean];
    },

    /** The deny-listed paths, normalised to forward slashes. */
    getDenyPaths() {
      return cleanList(store.get(PATHS_KEY, []), normalizeDenyPath);
    },

    /** Validates, normalises, stores and returns the deny-listed paths. */
    setDenyPaths(paths) {
      validateList(paths, 'deny-list paths');
      const clean = cleanList(paths, normalizeDenyPath);
      store.set(PATHS_KEY, clean);
      return [...clean];
    },

    /** FR-073 "Keep full sent text"; false unless explicitly stored as true. */
    getKeepFullSentText() {
      return store.get(KEEP_TEXT_KEY, DEFAULT_KEEP_FULL_SENT_TEXT) === true;
    },

    /** Stores the boolean and returns it; throws on anything else, keeping the stored value. */
    setKeepFullSentText(value) {
      if (typeof value !== 'boolean') throw new TypeError('"Keep full sent text" must be a boolean');
      store.set(KEEP_TEXT_KEY, value);
      return value;
    },

    /** Everything at once, in the shape runGuard(text, settings) takes. */
    getGuardSettings() {
      return {
        actions: api.getActions(),
        denyTerms: api.getDenyTerms(),
        denyPaths: api.getDenyPaths(),
        keepFullSentText: api.getKeepFullSentText(),
      };
    },
  };
  return api;
}

/**
 * Opens the persistent guard settings store backed by electron-store. In the
 * Electron main process `cwd` may be omitted (defaults to userData); outside
 * Electron (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'guard-settings')
 */
export async function openGuardSettingsStore({ cwd, name = 'guard-settings' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: {
      [ACTIONS_KEY]: { ...DEFAULT_GUARD_ACTIONS },
      [TERMS_KEY]: [],
      [PATHS_KEY]: [],
      [KEEP_TEXT_KEY]: DEFAULT_KEEP_FULL_SENT_TEXT,
    },
  });
  return createGuardSettingsStore({ store });
}
