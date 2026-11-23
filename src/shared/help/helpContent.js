// Per-screen help (epic 21 HELP-002, FR-145, NFR-041). Each screen id has one
// bundled markdown file, ./screens/<id>.md, with fixed sections:
//
//   # <screen title>
//   ## What this screen shows
//   ## How to read it
//   ## What to do next
//   ## Common questions        (3–6 "### Question?" headings, each with an answer)
//
// "Metrics on this screen" is not written in the file: loadScreenHelp builds it
// from the metric glossary (metricsForScreen) and places it after "How to read
// it". Shared by main and the renderer. Pure: no I/O; callers pass a reader
// (file name → markdown text, or null when there is no file), so main can read
// from disk and the renderer from bundled text.
import { SCREEN_IDS, metricsForScreen } from './glossary.js';

/** The sections every help file must have, in file order. */
export const REQUIRED_SECTIONS = Object.freeze(['What this screen shows', 'How to read it', 'What to do next', 'Common questions']);

/** The section generated from the glossary at render time. */
export const METRICS_SECTION = 'Metrics on this screen';

/** Render order of the sections (epic 21 §3). */
export const SECTION_ORDER = Object.freeze([
  'What this screen shows',
  'How to read it',
  METRICS_SECTION,
  'What to do next',
  'Common questions',
]);

const QUESTIONS_SECTION = 'Common questions';

/** Bounds on the number of common questions. */
export const QA_MIN = 3;
export const QA_MAX = 6;

/** Each screen's title, as the sidebar (NAV) and the screens show it. */
export const SCREEN_TITLES = Object.freeze({
  welcome: 'Welcome',
  indexing: 'Analysis Pipeline',
  overview: 'Overview',
  inventory: 'Size & Inventory',
  architecture: 'Architecture',
  complexity: 'Complexity',
  quality: 'Code Quality',
  deps: 'Dependencies',
  security: 'Security',
  external: 'External Service Calls',
  hotspots: 'Hotspots',
  history: 'Commit History',
  ask: 'Ask the Codebase',
  diagrams: 'Diagrams',
  codemap: 'Code Map',
  file: 'Files',
  report: 'Share Report',
  settings: 'Settings',
  'repo-settings': 'Repository Settings',
});

/** The help file name for a screen id, relative to src/shared/help/screens/. */
export function helpFileName(screen) {
  return `${screen}.md`;
}

const trimBlock = (lines) => lines.join('\n').replace(/^\s+|\s+$/g, '');

/**
 * Splits markdown into its H1 title, H2 sections and the "### Question?"
 * entries of "Common questions". Headings inside ``` / ~~~ fences are text.
 * @param {string} markdown
 * @returns {{title: string, sections: Array<{heading: string, body: string}>, questions: Array<{question: string, answer: string}>}}
 */
export function parseHelp(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n');
  let title = '';
  const sections = [];
  let current = null;
  let fence = null;
  for (const line of lines) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) fence = fence === null ? f[1] : fence === f[1] ? null : fence;
    if (fence === null && !f) {
      const h1 = /^#\s+(.+?)\s*#*\s*$/.exec(line);
      if (h1 && !title && sections.length === 0) { title = h1[1]; continue; }
      const h2 = /^##\s+(.+?)\s*#*\s*$/.exec(line);
      if (h2) { current = { heading: h2[1], lines: [] }; sections.push(current); continue; }
    }
    if (current) current.lines.push(line);
  }

  const questions = [];
  const out = sections.map((s) => {
    const body = trimBlock(s.lines);
    if (s.heading === QUESTIONS_SECTION) questions.push(...parseQuestions(s.lines));
    return { heading: s.heading, body };
  });
  return { title, sections: out, questions };
}

function parseQuestions(lines) {
  const qs = [];
  let cur = null;
  let fence = null;
  for (const line of lines) {
    const f = /^\s*(```|~~~)/.exec(line);
    if (f) fence = fence === null ? f[1] : fence === f[1] ? null : fence;
    const h3 = fence === null && !f ? /^###\s+(.+?)\s*#*\s*$/.exec(line) : null;
    if (h3) { cur = { question: h3[1], lines: [] }; qs.push(cur); continue; }
    if (cur) cur.lines.push(line);
  }
  return qs.map((q) => ({ question: q.question, answer: trimBlock(q.lines) }));
}

/**
 * Checks one screen's help file. Returns one message per problem ([] when valid),
 * each prefixed with the screen id.
 * @param {string} screen
 * @param {string|null} markdown  the file's text, null when there is no file
 * @returns {string[]}
 */
export function validateHelp(screen, markdown) {
  const errors = [];
  const err = (msg) => errors.push(`${screen}: ${msg}`);
  if (markdown === null || markdown === undefined) return [`${screen}: no help file (${helpFileName(screen)})`];
  if (!SCREEN_IDS.includes(screen)) err(`unknown screen id "${screen}"`);

  const h = parseHelp(markdown);
  const expected = SCREEN_TITLES[screen];
  if (!h.title) err('has no "# " title');
  else if (expected && h.title !== expected) err(`title "${h.title}" should be "${expected}"`);

  const seen = new Set();
  for (const s of h.sections) {
    if (s.heading === METRICS_SECTION) err(`"${METRICS_SECTION}" is generated from the glossary; do not write it in the file`);
    else if (!REQUIRED_SECTIONS.includes(s.heading)) err(`unknown section "${s.heading}"`);
    else if (seen.has(s.heading)) err(`duplicate section "${s.heading}"`);
    else {
      seen.add(s.heading);
      if (!s.body) err(`section "${s.heading}" is empty`);
    }
  }
  for (const r of REQUIRED_SECTIONS) if (!seen.has(r)) err(`missing section "${r}"`);

  const order = h.sections.map((s) => s.heading).filter((x, i, a) => REQUIRED_SECTIONS.includes(x) && a.indexOf(x) === i);
  const want = REQUIRED_SECTIONS.filter((r) => order.includes(r));
  if (order.join('|') !== want.join('|')) err(`sections out of order: expected ${want.join(', ')}`);

  if (seen.has(QUESTIONS_SECTION)) {
    const n = h.questions.length;
    if (n < QA_MIN || n > QA_MAX) err(`has ${n} common questions; expected ${QA_MIN}–${QA_MAX}`);
    for (const q of h.questions) if (!q.answer) err(`question "${q.question}" has no answer`);
  }
  return errors;
}

function read(readText, screen) {
  try {
    const text = readText(helpFileName(screen));
    return typeof text === 'string' ? text : null;
  } catch {
    return null;
  }
}

/**
 * Loads a screen's help: its written sections plus the generated metrics
 * section, in SECTION_ORDER.
 * @param {string} screen  a SCREEN_IDS id
 * @param {(fileName: string) => string|null} readText  file name (helpFileName) → markdown
 * @returns {null|{
 *   screen: string, title: string,
 *   sections: Array<{heading: string, body?: string, metrics?: object[]}>,
 *   questions: Array<{question: string, answer: string}>,
 *   metrics: object[],
 * }}  null when the screen has no help file
 */
export function loadScreenHelp(screen, readText) {
  const text = read(readText, screen);
  if (text === null) return null;
  const h = parseHelp(text);
  const metrics = metricsForScreen(screen);
  const byHeading = new Map(h.sections.map((s) => [s.heading, s]));
  const sections = [];
  for (const heading of SECTION_ORDER) {
    if (heading === METRICS_SECTION) sections.push({ heading, metrics });
    else if (byHeading.has(heading)) sections.push({ heading, body: byHeading.get(heading).body });
  }
  return { screen, title: h.title || SCREEN_TITLES[screen] || screen, sections, questions: h.questions, metrics };
}

/**
 * NFR-041 coverage: every screen in `screens` has a valid help file.
 * @param {string[]} screens
 * @param {(fileName: string) => string|null} readText
 * @returns {string[]}  one message per problem, [] when all are covered
 */
export function helpCoverage(screens, readText) {
  return screens.flatMap((s) => validateHelp(s, read(readText, s)));
}
