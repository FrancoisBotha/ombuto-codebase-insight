// Help panel model (epic 21 HELP-006, FR-144, FR-145): the toggle shortcut and
// the About tab's content for a screen. The help markdown is bundled with the
// renderer (no fetching, epic 21 §3 out of scope) and loaded through the
// shared loadScreenHelp, which adds "Metrics on this screen" from the glossary.
import { loadScreenHelp, SCREEN_TITLES } from '../../shared/help/helpContent.js';
import { getMetric } from '../../shared/help/glossary.js';

const FILES = import.meta.glob('../../shared/help/screens/*.md', { query: '?raw', import: 'default', eager: true });
const BY_NAME = Object.fromEntries(Object.entries(FILES).map(([p, text]) => [p.slice(p.lastIndexOf('/') + 1), text]));

/** F1 (no modifiers), or Ctrl+/ / Cmd+/ — the help panel toggle (FR-144). */
export function isHelpShortcut(e) {
  if (!e) return false;
  if (e.key === 'F1') return !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
  return (e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '/' || e.code === 'Slash');
}

/**
 * The About tab for a screen: its help sections in SECTION_ORDER (with the
 * glossary metrics section), or a stub with the screen title when there is no
 * help file. A `focusMetric` not on the screen is put first in the metrics
 * list, so "More in help" always has something to scroll to.
 * @param {string} screen
 * @param {string|null} [focusMetric]
 */
export function screenHelp(screen, focusMetric = null) {
  const help = loadScreenHelp(screen, (name) => BY_NAME[name] ?? null) ?? {
    screen,
    title: SCREEN_TITLES[screen] || screen,
    sections: [],
    questions: [],
    metrics: [],
  };
  const extra = focusMetric && !help.metrics.some((m) => m.id === focusMetric) ? getMetric(focusMetric) : null;
  if (!extra) return help;
  const metrics = [extra, ...help.metrics];
  const sections = help.sections.some((s) => Array.isArray(s.metrics))
    ? help.sections.map((s) => (Array.isArray(s.metrics) ? { ...s, metrics } : s))
    : [...help.sections, { heading: 'Metrics on this screen', metrics }];
  return { ...help, sections, metrics };
}
