// Report models for the HTML renderer tests (SHARE-002).
//
// fullModel()     the SHARE-001 model of the report fixture repo
//                 (./fullModel.json, built by buildReportModel over
//                 tests/unit/main/report/reportFixture.js), with every section
//                 available and a generated AI narrative.
// minimalModel()  only Summary and Health breakdown selected and available;
//                 every other section unavailable, the narrative not generated.
// hostileModel()  the full model with every repo-derived string replaced by
//                 markup, script and external-URL payloads (HOSTILE).
// emptyModel()    no analysis: every section unavailable.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BASE = JSON.parse(fs.readFileSync(path.join(HERE, 'fullModel.json'), 'utf8'));

const clone = (v) => JSON.parse(JSON.stringify(v));

export const NARRATIVE_TEXT =
  'fixture-repo is in fair shape with most risk in src/app.js. Two critical issues need attention: a committed AWS key and a vulnerable test dependency. Ownership is concentrated in one contributor.';

/** Every section available, the narrative generated. */
export function fullModel() {
  const m = clone(BASE);
  m.sections.narrative = {
    key: 'narrative',
    label: 'AI narrative',
    available: true,
    reason: null,
    aiWritten: true,
    text: NARRATIVE_TEXT,
    provider: 'ollama',
    model: 'llama3.2:3b',
  };
  m.availability = m.availability.map((a) => (a.key === 'narrative' ? { ...a, available: true, reason: null } : a));
  return m;
}

const UNAVAILABLE = Object.freeze({
  trend: 'No previous analysis to compare with.',
  hotspots: 'No hotspots were ranked for this commit.',
  risks: null,
  quality: 'Code quality was not analysed for this commit.',
  deps: 'No dependencies found (no supported lockfiles).',
  secrets: 'The secret scan is off. Turn it on in Settings and analyse again.',
  architecture: 'No modules were found in this commit.',
  narrative: 'The AI narrative is not generated yet.',
});

/**
 * Only Summary and Health selected; everything else unavailable (and the
 * unavailable ones still listed in `sections` where selected, as
 * buildReportModel does for selected-but-unavailable sections).
 */
export function minimalModel() {
  const m = clone(BASE);
  const keep = ['summary', 'health', 'trend', 'deps', 'secrets', 'architecture', 'narrative'];
  m.options.sections = keep;
  m.contributors = { hidden: false, count: 1 };
  m.options.includeNames = true;
  const sections = {};
  for (const key of keep) {
    if (key === 'summary' || key === 'health') sections[key] = m.sections[key];
    else sections[key] = { key, label: m.sections[key].label, available: false, reason: UNAVAILABLE[key] };
  }
  sections.narrative = { ...sections.narrative, aiWritten: true, text: null, provider: null, model: null };
  sections.summary.contributors = 1;
  sections.summary.activeContributors = 1;
  sections.summary.languages = [];
  m.sections = sections;
  m.availability = m.availability.map((a) => {
    const s = sections[a.key];
    const available = s ? s.available : false;
    return { ...a, selected: keep.includes(a.key), available, reason: available ? null : (UNAVAILABLE[a.key] ?? 'Unavailable.') };
  });
  return m;
}

/** A model for "nothing analysed" (emptyReportModel's shape). */
export function emptyModel() {
  const m = minimalModel();
  m.available = false;
  m.reason = 'Analyse a repository first.';
  m.repo = { name: null, branch: null };
  for (const key of Object.keys(m.sections)) m.sections[key] = { key, label: m.sections[key].label, available: false, reason: m.reason };
  return m;
}

const EVIL_URL = 'https://evil.example/x.png';

/** Hostile strings: markup, attribute breakouts, scripts and external URLs. */
export const HOSTILE = Object.freeze([
  '<script>alert(1)</script>',
  '"><img src=x onerror=alert(2)>',
  `'><a href="${EVIL_URL}">x</a>`,
  'javascript:alert(3)',
  `</style><link rel="stylesheet" href="${EVIL_URL}">`,
  `url(${EVIL_URL})`,
  '<svg onload=alert(4)>',
  '&amp;&lt;already&gt;',
]);

const hostile = (i) => `${HOSTILE[i % HOSTILE.length]}#${i}`;

/** Replace every string at `keys` in `obj` (deep) with a hostile string. */
function poison(value, keys, counter) {
  if (Array.isArray(value)) return value.map((v) => poison(v, keys, counter));
  if (value === null || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (keys.has(k) && typeof v === 'string') out[k] = hostile(counter.n++);
    else out[k] = poison(v, keys, counter);
  }
  return out;
}

// Repo-derived text fields across the sections: paths, package / rule names,
// risk text, names, branch, languages, diagram labels, narrative.
const TEXT_KEYS = new Set([
  'name', 'repoName', 'branch', 'language', 'path', 'modulePath', 'topOwner', 'reason', 'title', 'detail', 'targetRef',
  'package', 'version', 'latestVersion', 'license', 'flag', 'ecosystem', 'ruleId', 'ruleLabel', 'label', 'text',
  'provider', 'model', 'category', 'note', 'toneLabel', 'weightsVersion',
  // enum-like values the renderer must whitelist, never pass through as markup or class names
  'severity', 'level', 'tone', 'status', 'maxSeverity', 'direction', 'targetKind', 'shortSha',
]);

/** The full model with every repo-derived string hostile. */
export function hostileModel() {
  const m = fullModel();
  const counter = { n: 0 };
  const sections = {};
  for (const [key, s] of Object.entries(m.sections)) {
    const { key: k, available, ...rest } = s;
    sections[key] = { key: k, available, ...poison(rest, TEXT_KEYS, counter) };
  }
  // The architecture diagram's node labels too (ids stay, so the layout still matches).
  const d = sections.architecture.diagram;
  d.nodes = d.nodes.map((n) => ({ ...n, label: hostile(counter.n++) }));
  sections.architecture.note = hostile(counter.n++);
  sections.architecture.truncated = true;
  m.sections = sections;
  m.repo = { name: hostile(counter.n++), branch: hostile(counter.n++) };
  return m;
}
