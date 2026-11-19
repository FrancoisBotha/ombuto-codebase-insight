// Handlers behind the epic 11 guard IPC channels (GUARD-005): the guard
// settings (FR-072, FR-073), the "What was sent" log (FR-074) and the
// renderer's answer to a guard decision; and the epic 13 local-LLM guard tier
// settings and last measured check latency (LCLI-005, FR-085, FR-086). Pure of Electron: main injects the
// guard settings store, a reader over the open repo's insight.db and the
// decision broker (./guardDecisions.js). See src/shared/ipcChannels.js for
// the payloads.
//
// guard_log is read here, inside src/main/ai/, like every ai_* table (NFR-018).
// Findings carry spans, never flagged values; sent_text is returned only by
// the single-entry detail, and only when "Keep full sent text" stored it.
import { GUARD_ACTIONS, GUARD_CHECKS } from './guard.js';
import { getGuardLogEntry, guardLogIdForAnswer, listGuardLog } from './guardLog.js';
import {
  MAX_DENY_ENTRIES,
  MAX_DENY_ENTRY_LENGTH,
  LLM_TIER_PROVIDERS,
  MAX_LLM_TIER_MODEL_LENGTH,
} from '../../settings/guardSettingsStore.js';

/** The LLM tier settings the renderer may change (the latency is measured, not set). */
const LLM_TIER_KEYS = Object.freeze(['llmTierEnabled', 'llmTierAction', 'llmTierProvider', 'llmTierModel']);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (code, message) => ({ ok: false, code, message });

function listProblem(values, label) {
  if (!Array.isArray(values) || !values.every((v) => typeof v === 'string')) return `${label} must be a list of strings.`;
  if (values.length > MAX_DENY_ENTRIES) return `${label} can hold at most ${MAX_DENY_ENTRIES} entries.`;
  if (values.some((v) => v.trim().length > MAX_DENY_ENTRY_LENGTH)) return `${label} entries can be at most ${MAX_DENY_ENTRY_LENGTH} characters.`;
  return null;
}

/**
 * @param {object} deps
 * @param {ReturnType<import('../../settings/guardSettingsStore.js').createGuardSettingsStore>} deps.guardSettings
 * @param {<T>(fn: (db: import('better-sqlite3').Database) => T) => T | null} deps.readDb
 *        runs fn on the open repo's insight.db; null when there is no repo or no database
 * @param {{respond: (sender: object, requestId: string, choice: string) => boolean}} [deps.decisions]
 */
export function createGuardHandlers({ guardSettings, readDb, decisions = null } = {}) {
  if (!guardSettings || typeof guardSettings.getGuardSettings !== 'function') {
    throw new TypeError('createGuardHandlers needs the guard settings store');
  }
  if (typeof readDb !== 'function') throw new TypeError('createGuardHandlers needs readDb(fn)');

  const view = () => {
    const { actions, denyTerms, denyPaths, keepFullSentText } = guardSettings.getGuardSettings();
    return { actions, denyTerms, denyPaths, keepFullSentText };
  };

  /** Runs a read; null without a database, and null (not a throw) when the read fails. */
  const read = (fn) => {
    try {
      return readDb(fn) ?? null;
    } catch {
      return null;
    }
  };

  return {
    /** GUARD_SETTINGS_GET: { actions, denyTerms, denyPaths, keepFullSentText }. */
    getGuardSettings: view,

    /**
     * GUARD_SETTINGS_SET ({ actions?, denyTerms?, denyPaths?, keepFullSentText? }).
     * Validates everything first; nothing is saved unless all of it is valid.
     */
    setGuardSettings(patch) {
      if (!isPlainObject(patch)) return fail('bad_request', 'Guard settings must be an object.');
      const { actions, denyTerms, denyPaths, keepFullSentText } = patch;
      if (actions !== undefined) {
        if (!isPlainObject(actions)) return fail('bad_request', 'Guard actions must be an object.');
        for (const [check, action] of Object.entries(actions)) {
          if (!GUARD_CHECKS.includes(check)) return fail('bad_request', `The guard check must be one of ${GUARD_CHECKS.join(', ')}.`);
          if (!GUARD_ACTIONS.includes(action)) return fail('bad_request', `The guard action must be one of ${GUARD_ACTIONS.join(', ')}.`);
        }
      }
      for (const [value, label] of [
        [denyTerms, 'The deny-list terms'],
        [denyPaths, 'The deny-list paths'],
      ]) {
        const problem = value === undefined ? null : listProblem(value, label);
        if (problem) return fail('bad_request', problem);
      }
      if (keepFullSentText !== undefined && typeof keepFullSentText !== 'boolean') {
        return fail('bad_request', '"Keep full sent text" must be true or false.');
      }
      try {
        if (actions !== undefined) guardSettings.setActions(actions);
        if (denyTerms !== undefined) guardSettings.setDenyTerms(denyTerms);
        if (denyPaths !== undefined) guardSettings.setDenyPaths(denyPaths);
        if (keepFullSentText !== undefined) guardSettings.setKeepFullSentText(keepFullSentText);
      } catch (err) {
        return fail('bad_request', err instanceof Error ? err.message : String(err));
      }
      return { ok: true, settings: view() };
    },

    // --- the local-LLM guard tier (epic 13 LCLI-005, FR-085, FR-086) ---------------

    /**
     * LLM_GUARD_SETTINGS_GET: { llmTierEnabled, llmTierAction, llmTierProvider ('embedded'|'ollama'|null),
     * llmTierModel (string|null), llmTierLastLatencyMs (number|null) }.
     */
    getLlmGuardSettings: () => guardSettings.getLlmTierSettings(),

    /**
     * LLM_GUARD_SETTINGS_SET ({ llmTierEnabled?, llmTierAction?, llmTierProvider?, llmTierModel? })
     * → { ok: true, settings } | { ok: false, code: 'bad_request', message }. Validates everything
     * first; nothing is saved unless all of it is valid. The latency is measured, never set here.
     */
    setLlmGuardSettings(patch) {
      if (!isPlainObject(patch)) return fail('bad_request', 'LLM guard settings must be an object.');
      const unknown = Object.keys(patch).find((k) => !LLM_TIER_KEYS.includes(k));
      if (unknown !== undefined) return fail('bad_request', `Unknown LLM guard setting "${unknown}". Allowed: ${LLM_TIER_KEYS.join(', ')}.`);
      const { llmTierEnabled, llmTierAction, llmTierProvider, llmTierModel } = patch;
      if (llmTierEnabled !== undefined && typeof llmTierEnabled !== 'boolean') return fail('bad_request', '"Local-LLM check" must be true or false.');
      if (llmTierAction !== undefined && !GUARD_ACTIONS.includes(llmTierAction)) {
        return fail('bad_request', `The LLM guard action must be one of ${GUARD_ACTIONS.join(', ')}.`);
      }
      if (llmTierProvider !== undefined && llmTierProvider !== null && !LLM_TIER_PROVIDERS.includes(llmTierProvider)) {
        return fail('bad_request', `The LLM guard provider must be null (the default) or one of ${LLM_TIER_PROVIDERS.join(', ')}.`);
      }
      if (llmTierModel !== undefined && llmTierModel !== null) {
        if (typeof llmTierModel !== 'string') return fail('bad_request', 'The LLM guard model must be a string or null.');
        if (llmTierModel.trim().length > MAX_LLM_TIER_MODEL_LENGTH) {
          return fail('bad_request', `The LLM guard model can be at most ${MAX_LLM_TIER_MODEL_LENGTH} characters.`);
        }
      }
      try {
        return { ok: true, settings: guardSettings.setLlmTierSettings({ llmTierEnabled, llmTierAction, llmTierProvider, llmTierModel }) };
      } catch (err) {
        return fail('bad_request', err instanceof Error ? err.message : String(err));
      }
    },

    /** LLM_GUARD_LATENCY_GET: { latencyMs } — the last measured check latency, null before the first check. */
    getLlmGuardLatency: () => ({ latencyMs: guardSettings.getLlmTierSettings().llmTierLastLatencyMs ?? null }),

    /** GUARD_LOG_LIST ({ offset, limit }): a page newest first, or null with no repo. */
    listGuardLog(options) {
      const opts = isPlainObject(options) ? options : {};
      return read((db) => listGuardLog(db, { offset: Number(opts.offset), limit: Number(opts.limit) }));
    },

    /** GUARD_LOG_ENTRY (id): one entry with findings and sentText (when kept), or null. */
    getGuardLogEntry(id) {
      return read((db) => getGuardLogEntry(db, id));
    },

    /** GUARD_LOG_FOR_ANSWER (answerId): the answer's log id, or null. */
    guardLogIdForAnswer(answerId) {
      return read((db) => guardLogIdForAnswer(db, answerId));
    },

    /** GUARD_DECISION_RESPOND (requestId, choice): true when it answered this window's pending decision. */
    respondGuardDecision(sender, requestId, choice) {
      if (!decisions || typeof decisions.respond !== 'function') return false;
      return decisions.respond(sender, requestId, choice) === true;
    },
  };
}
