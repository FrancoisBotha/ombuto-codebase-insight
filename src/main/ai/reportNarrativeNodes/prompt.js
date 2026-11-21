// The report narrative's prompt (epic 22 SHARE-006, FR-154). The model gets
// the serialised report model for the selected sections and nothing else: no
// code, no file content and no secret values (the report model holds none,
// NFR-044). The AI narrative section itself, unavailable sections and the
// architecture diagram's drawing are left out; the architecture section keeps
// its module names and counts.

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
  return [
    'You write the short summary at the top of a codebase health report.',
    'Write 3-5 sentences of plain prose for a lead or a new teammate: the overall health, the main risks and what to look at first.',
    'Use only the facts in the report data below. Do not use any other knowledge and do not guess about the code.',
    'Mention only file paths, package names and numbers that appear in the report data. Do not invent or compute new numbers. Do not mention dates other than the analysis date.',
    'No headings, no lists, no markdown, no code. Refer to people only as they appear in the data.',
  ].join(' ');
}

/** The messages for one narrative: the rules, then the report data. */
export function buildNarrativeMessages(data) {
  return [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: `Report data (JSON):\n${JSON.stringify(data)}\n\nWrite the summary.` },
  ];
}

/** The correction sent with the one retry. */
export function buildRetryMessage({ unknownFiles = [], unknownNumbers = [], empty = false }) {
  const parts = [];
  if (empty) parts.push('Your summary was empty.');
  if (unknownFiles.length > 0) parts.push(`Your summary named files that are not in the report data: ${unknownFiles.join(', ')}.`);
  if (unknownNumbers.length > 0) parts.push(`Your summary used numbers that are not in the report data: ${unknownNumbers.join(', ')}.`);
  parts.push('Write the 3-5 sentences again using only file paths, package names and numbers from the report data above.');
  return parts.join(' ');
}
