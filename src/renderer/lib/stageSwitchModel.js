// Pure view-model for the stage switches on the Analysis Pipeline rows (epic
// 32 FR-189, §6, PIPE-005). The switch ids, the "needs" relation, the locked
// stages and their reasons all come from the shared registry
// (src/shared/pipeline/stageSwitches.js); this file only decides what each
// row shows. No DOM, no IPC, no Vue.
import {
  STAGE_SWITCHES,
  LOCKED_STAGES,
  defaultSwitches,
  NEEDS_HISTORY_REASON,
  OFF_FOR_REPO_REASON,
  OFF_IN_SETTINGS_REASON,
} from '../../shared/pipeline/stageSwitches.js';

/**
 * Where "Off in Repository Settings" opens Repository Settings (epic 33,
 * REPSET-005), per repo preference key: the option's row in the ANALYSIS card
 * (`sfocus` is the row's data attribute, without the `data-` prefix).
 */
export const SETTINGS_TARGETS = Object.freeze({
  secretScan: Object.freeze({ sfocus: 'secret-scan' }),
  moduleSummaries: Object.freeze({ sfocus: 'module-summaries' }),
  semanticSearch: Object.freeze({ sfocus: 'semantic-search' }),
});

export const PENDING_CHANGE_LINE = 'Applies from the next run';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The repo's stored switches with every unknown or missing one on (null → all on). */
export function normaliseSwitches(stored) {
  const switches = defaultSwitches();
  if (!isPlainObject(stored)) return switches;
  for (const id of Object.keys(switches)) if (stored[id] === false) switches[id] = false;
  return switches;
}

/**
 * What a stage row shows at its right end, left of the count.
 *
 * @param {string} stageId  pipeline_stage.stage
 * @param {object} ctx
 * @param {Record<string, boolean>} ctx.switches  the repo's switches (normaliseSwitches)
 * @param {Record<string, boolean|null>} [ctx.globals]  the repo's Analysis options by key; only `false` counts as off
 * @returns {{lock: string|null, switches: Array<{id: string, label: string, on: boolean, disabled: boolean,
 *            lockReason: string|null, offInSettings: boolean, settingsTarget: object|null}>}}
 *          `lock` is the tooltip of a stage that always runs; null on switchable stages and unknown ids.
 */
export function stageControls(stageId, { switches, globals = {} } = {}) {
  const locked = LOCKED_STAGES.find((l) => l.stage === stageId);
  if (locked) return { lock: locked.reason, switches: [] };
  const sw = normaliseSwitches(switches);
  const g = isPlainObject(globals) ? globals : {};
  const out = STAGE_SWITCHES.filter((s) => s.stage === stageId).map((s) => {
    const offInSettings = s.globalSetting !== null && g[s.globalSetting] === false;
    const needsOff = s.needs !== null && sw[s.needs] !== true;
    return {
      id: s.id,
      label: s.label,
      // A switch whose `needs` is off is off too (Extract history off → Extract blame off).
      on: needsOff ? false : sw[s.id],
      disabled: offInSettings || needsOff,
      lockReason: needsOff ? NEEDS_HISTORY_REASON : null,
      offInSettings,
      settingsTarget: offInSettings ? SETTINGS_TARGETS[s.globalSetting] ?? null : null,
    };
  });
  return { lock: null, switches: out };
}

/** OFF_IN_SETTINGS_REASON, re-exported for the view's link text. */
export const OFF_IN_SETTINGS = OFF_IN_SETTINGS_REASON;

const sha7 = (sha) => (typeof sha === 'string' && sha ? sha.slice(0, 7) : null);

/**
 * The unit label of a stage skipped because it was switched off for this
 * repo: "Off for this repo", plus "· results from <sha7>" when the run's
 * stage_switches records a fromCommit for one of the stage's switches.
 * Null for any other stage.
 *
 * @param {{id: string, status: string, message?: string|null}} stage  a run-model stage
 * @param {Record<string, {state?: string, fromCommit?: string|null}>} [stageSwitches]  pipeline_run.stage_switches
 */
export function offForRepoLabel(stage, stageSwitches = {}) {
  if (!stage || stage.status !== 'skipped' || stage.message !== OFF_FOR_REPO_REASON) return null;
  const recorded = isPlainObject(stageSwitches) ? stageSwitches : {};
  const from = STAGE_SWITCHES.filter((s) => s.stage === stage.id)
    .map((s) => sha7(isPlainObject(recorded[s.id]) ? recorded[s.id].fromCommit : null))
    .find(Boolean);
  return from ? `${OFF_FOR_REPO_REASON} · results from ${from}` : OFF_FOR_REPO_REASON;
}

/**
 * pipeline_run.stage_switches as an object: accepts the parsed object or its
 * JSON text; anything else (old runs, bad JSON) is `{}`, which means all ran.
 */
export function parseStageSwitches(value) {
  if (isPlainObject(value)) return value;
  if (typeof value === 'string' && value) {
    try {
      const parsed = JSON.parse(value);
      return isPlainObject(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}
