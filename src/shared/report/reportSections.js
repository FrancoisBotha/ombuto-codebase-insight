// The Share Report's sections and per-repo settings (epic 22 FR-151, FR-152,
// SHARE-001). Pure: no I/O. Shared by main (report model, settings store) and
// the renderer (the section checklist).
//
// Settings: `{ sections, includeNames }`, remembered per repo. `sections` is a
// list of REPORT_SECTION_KEYS, always kept in report order without
// duplicates; `includeNames` puts real contributor names back (hidden by
// default: authors read "Contributor A", "Contributor B", ...).

/** Every report section, in report order. */
export const REPORT_SECTION_KEYS = Object.freeze([
  'summary',
  'health',
  'trend',
  'hotspots',
  'risks',
  'quality',
  'antipatterns',
  'deps',
  'secrets',
  'architecture',
  'narrative',
]);

/** Section headings. */
export const REPORT_SECTION_LABELS = Object.freeze({
  summary: 'Summary',
  health: 'Health breakdown',
  trend: 'Trend',
  hotspots: 'Top hotspots',
  risks: 'Key risks',
  quality: 'Code quality',
  antipatterns: 'Anti-patterns',
  deps: 'Dependency health',
  secrets: 'Secrets',
  architecture: 'Architecture',
  narrative: 'AI narrative',
});

/** Default settings: every section but the (optional) AI narrative, names hidden. */
export const DEFAULT_REPORT_SETTINGS = Object.freeze({
  sections: Object.freeze(REPORT_SECTION_KEYS.filter((k) => k !== 'narrative')),
  includeNames: false,
});

/** True for a known section key. */
export const isReportSection = (key) => REPORT_SECTION_KEYS.includes(key);

/** Known keys of `list` in report order without duplicates; a non-array reads as `fallback`. */
export function normaliseReportSections(list, fallback = DEFAULT_REPORT_SETTINGS.sections) {
  const source = Array.isArray(list) ? list : fallback;
  const wanted = new Set(source.filter(isReportSection));
  return REPORT_SECTION_KEYS.filter((k) => wanted.has(k));
}

/** `{ sections, includeNames }` from anything (absent or corrupt parts take the defaults). */
export function normaliseReportSettings(value) {
  const v = value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return { sections: normaliseReportSections(v.sections), includeNames: v.includeNames === true };
}

/**
 * "Contributor A" for index 0, ..., "Contributor Z", then "Contributor AA",
 * "Contributor AB", ... (spreadsheet-column letters).
 *
 * @param {number} index  0-based
 */
export function contributorAlias(index) {
  let n = Math.max(0, Math.floor(index));
  let letters = '';
  do {
    letters = String.fromCharCode(65 + (n % 26)) + letters;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return `Contributor ${letters}`;
}
