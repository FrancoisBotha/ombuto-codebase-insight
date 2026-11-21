// Prompt overrides (epic 25 PROMPT-001, FR-160): the user's edits of the
// prompt registry's editable parts, app-wide, in electron-store under
// `promptOverrides`:
//
//   { [promptId]: { [partKey]: { text, savedAt, defaultSha256 } } }
//
// `savedAt` is an ISO time; `defaultSha256` is the SHA-256 of the shipped
// default the text was edited from, so Settings can say when an app update
// changed that default. Main validates every save: the id and part exist,
// the part is editable, and the text is not empty and at most 20,000
// characters (40,000 for codemap.*). A save is all or nothing. Text equal to
// the default is not stored (the part is back to its default).
//
// `createPromptOverridesStore` takes any object with get/set so unit tests
// can use an in-memory store; `openPromptOverridesStore` wires electron-store.
import { PART_KINDS, defaultPartText, getPrompt, maxOverrideChars, sha256 } from './promptRegistry.js';

export const PROMPT_OVERRIDES_KEY = 'promptOverrides';

/** A rejected save or reset; `code` is unknown_prompt | unknown_part | not_editable | empty | too_long | bad_request. */
export class PromptOverrideError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'PromptOverrideError';
    this.code = code;
  }
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function promptOrThrow(id) {
  const prompt = typeof id === 'string' ? getPrompt(id) : null;
  if (!prompt) throw new PromptOverrideError(`Unknown prompt: ${String(id)}.`, 'unknown_prompt');
  return prompt;
}

function editablePartOrThrow(prompt, key) {
  const part = prompt.parts.find((p) => p.key === key);
  if (!part) throw new PromptOverrideError(`Unknown part "${key}" of prompt ${prompt.id}.`, 'unknown_part');
  if (part.kind !== PART_KINDS.EDITABLE) throw new PromptOverrideError(`Part "${key}" of prompt ${prompt.id} is not editable.`, 'not_editable');
  return part;
}

function checkText(prompt, key, text) {
  if (typeof text !== 'string' || text.trim() === '') {
    throw new PromptOverrideError(`The text of "${key}" can't be empty.`, 'empty');
  }
  const max = maxOverrideChars(prompt.id);
  if (text.length > max) {
    throw new PromptOverrideError(`The text of "${key}" is longer than ${max.toLocaleString('en-US')} characters.`, 'too_long');
  }
}

/** Keeps the stored entries that still name an editable part and carry text. */
function sanitise(raw) {
  const out = {};
  if (!isObject(raw)) return out;
  for (const [id, parts] of Object.entries(raw)) {
    const prompt = getPrompt(id);
    if (!prompt || !isObject(parts)) continue;
    for (const [key, entry] of Object.entries(parts)) {
      const part = prompt.parts.find((p) => p.key === key);
      if (!part || part.kind !== PART_KINDS.EDITABLE || !isObject(entry) || typeof entry.text !== 'string' || entry.text.trim() === '') continue;
      out[id] ??= {};
      out[id][key] = {
        text: entry.text,
        savedAt: typeof entry.savedAt === 'string' ? entry.savedAt : null,
        defaultSha256: typeof entry.defaultSha256 === 'string' ? entry.defaultSha256 : null,
      };
    }
  }
  return out;
}

/**
 * @param {object} options
 * @param {{get: Function, set: Function}} options.store  electron-store or any get/set object
 * @param {() => string} [options.now]  ISO time of a save
 */
export function createPromptOverridesStore({ store, now = () => new Date().toISOString() } = {}) {
  if (!store || typeof store.get !== 'function' || typeof store.set !== 'function') {
    throw new TypeError('createPromptOverridesStore needs a store with get(key, default) and set(key, value)');
  }

  const read = () => sanitise(store.get(PROMPT_OVERRIDES_KEY, {}));
  const write = (all) => store.set(PROMPT_OVERRIDES_KEY, all);

  return {
    /** Every valid override, { [id]: { [part]: { text, savedAt, defaultSha256 } } }. */
    getAll() {
      return read();
    },

    /** The overrides of one prompt ({} when none). */
    get(id) {
      return read()[id] ?? {};
    },

    /**
     * Saves edited parts of prompt `id`. Every part is validated before any is
     * stored. Text equal to the shipped default removes that part's override.
     * @param {string} id
     * @param {Record<string, string>} parts  part key → text
     * @returns {object} every override after the save
     */
    save(id, parts) {
      const prompt = promptOrThrow(id);
      if (!isObject(parts) || Object.keys(parts).length === 0) {
        throw new PromptOverrideError('Nothing to save: give at least one part and its text.', 'bad_request');
      }
      for (const [key, text] of Object.entries(parts)) {
        editablePartOrThrow(prompt, key);
        checkText(prompt, key, text);
      }
      const all = read();
      const next = { ...(all[id] ?? {}) };
      const savedAt = now();
      for (const [key, text] of Object.entries(parts)) {
        const shipped = defaultPartText(id, key);
        if (text === shipped) delete next[key];
        else next[key] = { text, savedAt, defaultSha256: sha256(shipped) };
      }
      if (Object.keys(next).length) all[id] = next;
      else delete all[id];
      write(all);
      return all;
    },

    /**
     * Back to the shipped default: one part, or every part of the prompt.
     * @param {string} id
     * @param {string} [key]
     * @returns {object} every override after the reset
     */
    reset(id, key) {
      const prompt = promptOrThrow(id);
      if (key !== undefined && key !== null) editablePartOrThrow(prompt, key);
      const all = read();
      if (key === undefined || key === null) delete all[id];
      else if (all[id]) {
        delete all[id][key];
        if (Object.keys(all[id]).length === 0) delete all[id];
      }
      write(all);
      return all;
    },
  };
}

/**
 * Opens the persistent store backed by electron-store. In the Electron main
 * process `cwd` may be omitted (defaults to userData); outside Electron
 * (tests) pass an absolute `cwd`.
 *
 * @param {object} [options]
 * @param {string} [options.cwd]
 * @param {string} [options.name]  file name without extension (default 'prompt-overrides')
 */
export async function openPromptOverridesStore({ cwd, name = 'prompt-overrides' } = {}) {
  const { default: ElectronStore } = await import('electron-store');
  const store = new ElectronStore({
    name,
    ...(cwd ? { cwd } : {}),
    defaults: { [PROMPT_OVERRIDES_KEY]: {} },
  });
  return createPromptOverridesStore({ store });
}
