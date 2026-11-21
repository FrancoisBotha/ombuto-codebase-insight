// The report narrative's prompt (epic 22 SHARE-006, FR-154). The model gets
// the serialised report model for the selected sections and nothing else: no
// code, no file content and no secret values (the report model holds none,
// NFR-044). The AI narrative section itself, unavailable sections and the
// architecture diagram's drawing are left out; the architecture section keeps
// its module names and counts. The wording lives in the prompt registry
// ('report.narrative', 'report.retry'; ../prompts/promptRegistry.js).
import { composePrompt } from '../prompts/promptRegistry.js';

const SKIP_KEYS = new Set(['key', 'available', 'reason']);

const isoDate = (seconds) => {
  const d = new Date(seconds * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
};

/** A deep copy with *At timestamps (unix seconds) as YYYY-MM-DD dates. */
function plain(value, key = '') {
  if (Array.isArray(value)) return value.map((v) => plain(v));
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = plain(v, k);
    }
    return out;
  }
  if (typeof value === 'number' && /At$/.test(key) && Number.isFinite(value)) return isoDate(value);
  return value;
}

function sectionData(key, section) {
  if (key === 'architecture') {
    const nodes = Array.isArray(section.diagram?.nodes) ? section.diagram.nodes : [];
    return {
      label: section.label,
      modules: nodes.map((n) => n.label ?? n.id),
      shownModules: section.shownModules,
      totalModules: section.totalModules,
      truncated: section.truncated,
      note: section.note ?? null,
    };
  }
  const out = {};
  for (const [k, v] of Object.entries(section)) if (!SKIP_KEYS.has(k)) out[k] = v;
  return plain(out);
}

/**
 * What the model is given: the repo, the commit, the analysis date, the
 * contributor option and each selected, available section (report order),
 * without the narrative.
 *
 * @param {object} model  a report model (src/main/report/reportModel.js)
 */
export function promptModel(model) {
  const sections = {};
  for (const [key, section] of Object.entries(model?.sections ?? {})) {
    if (key === 'narrative' || !section?.available) continue;
    sections[key] = sectionData(key, section);
  }
  return {
    repo: model?.repo?.name ?? null,
    branch: model?.repo?.branch ?? null,
    commit: model?.shortSha ?? null,
    analysedAt: Number.isFinite(model?.analysedAt) ? isoDate(model.analysedAt) : null,
    contributorNames: model?.contributors?.hidden === false ? 'shown' : 'hidden (Contributor A, Contributor B, ...)',
    sections,
  };
}

/** The system message: the rules. */
export function buildSystemPrompt() {
  return composePrompt('report.narrative', { data: null })[0].content;
}

/** The messages for one narrative: the rules, then the report data. */
export function buildNarrativeMessages(data) {
  return composePrompt('report.narrative', { data });
}

/** The correction sent with the one retry. */
export function buildRetryMessage({ unknownFiles = [], unknownNumbers = [], empty = false }) {
  return composePrompt('report.retry', { unknownFiles, unknownNumbers, empty })[0].content;
}
