// Handlers behind IPC.PROMPTS_LIST / PROMPTS_GET / PROMPTS_SAVE / PROMPTS_RESET
// (epic 25 PROMPT-001, FR-159, FR-160). Pure of Electron: main injects the
// overrides store, so unit tests drive them without one.
//
//   list()           every prompt: { id, title, flow, usedBy, description,
//                    viewOnly, customised, defaultChanged }
//   get(id)          one prompt in full, or null: the list fields plus
//                    `messages` (the composed preview, placeholders as
//                    «label» markers, saved edits applied) and `parts` in the
//                    order they are sent, each { key, kind, role, text,
//                    default, customised, defaultChanged, savedAt, reason,
//                    label, description, note }
//   save({id, parts}) validates and stores the edited parts →
//                    { ok: true, prompt } | { ok: false, code, message }
//   reset(id, part?)  back to the shipped default → same result shape
//
// `defaultChanged` is true when a stored override's defaultSha256 differs
// from the SHA-256 of the current shipped default (an app update changed it).
// Saved edits apply to the next request of the flow; nothing stored is
// regenerated.
import { PART_KINDS, PROMPTS, getPrompt, previewPrompt, sha256 } from './promptRegistry.js';

const errorResult = (err) => ({ ok: false, code: err?.code ?? 'error', message: err?.message ?? String(err) });

function partView(part, stored) {
  const override = part.kind === PART_KINDS.EDITABLE ? (stored?.[part.key] ?? null) : null;
  const view = { key: part.key, kind: part.kind, role: part.role };
  if (part.kind === PART_KINDS.EDITABLE) {
    view.default = part.text;
    view.text = override ? override.text : part.text;
    view.customised = Boolean(override);
    view.defaultChanged = Boolean(override && override.defaultSha256 !== sha256(part.text));
    view.savedAt = override?.savedAt ?? null;
  } else if (part.kind === PART_KINDS.LOCKED) {
    view.text = typeof part.text === 'function' ? `«${part.previewLabel}»` : part.text;
    view.reason = part.reason;
  } else {
    view.label = part.label;
    view.description = part.description;
  }
  if (part.tokens) view.tokens = Object.fromEntries(Object.entries(part.tokens).map(([name, t]) => [name, t.label]));
  if (part.note) view.note = part.note;
  return view;
}

function summary(prompt, stored) {
  const parts = prompt.parts.map((p) => partView(p, stored));
  return {
    id: prompt.id,
    title: prompt.title,
    flow: prompt.flow,
    usedBy: [...prompt.usedBy],
    description: prompt.description,
    viewOnly: prompt.viewOnly,
    customised: parts.some((p) => p.customised),
    defaultChanged: parts.some((p) => p.defaultChanged),
    parts,
  };
}

/**
 * @param {object} deps
 * @param {ReturnType<import('./promptOverridesStore.js').createPromptOverridesStore>} deps.overrides
 */
export function createPromptsHandlers({ overrides } = {}) {
  if (!overrides || typeof overrides.getAll !== 'function' || typeof overrides.save !== 'function' || typeof overrides.reset !== 'function') {
    throw new TypeError('createPromptsHandlers needs the prompt overrides store');
  }

  function full(id, all = overrides.getAll()) {
    const prompt = getPrompt(id);
    if (!prompt) return null;
    return { ...summary(prompt, all[id]), messages: previewPrompt(id, all).messages };
  }

  return {
    list() {
      const all = overrides.getAll();
      return PROMPTS.map((p) => {
        const { parts: _parts, ...rest } = summary(p, all[p.id]);
        return rest;
      });
    },

    get(id) {
      return typeof id === 'string' ? full(id) : null;
    },

    save(payload) {
      try {
        if (!payload || typeof payload !== 'object' || typeof payload.id !== 'string') {
          return { ok: false, code: 'bad_request', message: 'Save needs { id, parts }.' };
        }
        const all = overrides.save(payload.id, payload.parts);
        return { ok: true, prompt: full(payload.id, all) };
      } catch (err) {
        return errorResult(err);
      }
    },

    reset(id, part) {
      try {
        const all = overrides.reset(id, part);
        return { ok: true, prompt: full(id, all) };
      } catch (err) {
        return errorResult(err);
      }
    },
  };
}
