// Help graph node 1: loadHelp. Reads the screen's bundled help
// (src/shared/help/screens/<screen>.md, HELP-002) and the glossary entries for
// the screen (HELP-001). These and the screen context are the only material the
// model may answer from (FR-146). Nothing is fetched from anywhere else.
// XLAP-029: for a question about why something was or was not flagged or
// scored, also the most relevant entries of the bundled assumption register
// (src/shared/help/assumptions.json), which the answer can cite.
import fs from 'node:fs';
import { loadScreenHelp, METRICS_SECTION, SCREEN_TITLES } from '../../../shared/help/helpContent.js';
import { metricsForScreen } from '../../../shared/help/glossary.js';
import { assumptionsForQuestion } from '../../../shared/help/assumptionsHelp.js';
import { emitStep, helpContext } from './context.js';

const SCREENS_DIR = new URL('../../../shared/help/screens/', import.meta.url);

/** Reads a bundled help file by name (helpFileName); null when there is none. */
export function readBundledHelp(fileName) {
  try {
    return fs.readFileSync(new URL(fileName, SCREENS_DIR), 'utf8');
  } catch {
    return null;
  }
}

/** The screen's written help as plain text: its sections, without the generated metrics list. */
function helpText(help) {
  if (!help) return '';
  return help.sections
    .filter((s) => s.heading !== METRICS_SECTION && typeof s.body === 'string' && s.body !== '')
    .map((s) => `## ${s.heading}\n${s.body}`)
    .join('\n\n');
}

export async function loadHelpNode(state, config) {
  emitStep(config, 'loadHelp', state);
  const { readHelp } = helpContext(config);
  const help = loadScreenHelp(state.screen, readHelp ?? readBundledHelp);
  const glossary = metricsForScreen(state.screen).map((m) => ({
    id: m.id,
    name: m.name,
    short: m.short,
    long: m.long,
    formula: m.formula ?? null,
  }));
  return {
    title: help?.title ?? SCREEN_TITLES[state.screen] ?? state.screen,
    helpText: helpText(help),
    glossary,
    assumptions: assumptionsForQuestion(state.question),
  };
}
