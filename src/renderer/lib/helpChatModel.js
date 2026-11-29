// Help chat view model (epic 21 HELP-009, FR-146): the pure pieces behind the
// "Ask about this screen" tab. The screen descriptor sent with a question (a
// small plain object, never the DOM: NFR-042), the step labels for the help
// graph's node events, the answer eyebrow (method · provider · model, the
// same text as the title-bar badge) and the starter questions (the help
// file's "Common questions").
import { providerIndicator, READINESS } from './providerIndicatorModel.js';
import { privacyModeFromState } from './privacyModel.js';
import { resolveHotspotMetric } from './hotspotTreemap.js';
import { screenHelp } from './helpPanelModel.js';

/** What the tab shows while each help graph node runs (HELP_EVENT step values). */
const STEP_LABELS = Object.freeze({
  reading_help: "Reading this screen's help",
  reading_screen: 'Reading what the screen shows',
  checking: 'Checking the request',
  loading: 'Loading the model',
  generating: 'Writing the answer',
  validating: 'Checking the sources',
});

export const helpStepLabel = (step) => STEP_LABELS[step] ?? 'Working…';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * The plain screen descriptor { selection, tab, filters } for `screen` from the
 * insight store's state (main's screenContext normalises it again).
 * @param {string} screen
 * @param {object} S  insightStore.state
 */
export function helpDescriptor(screen, S = {}) {
  switch (screen) {
    case 'hotspots': {
      const metric = resolveHotspotMetric(S.metric);
      const filters = metric?.key ? { metric: metric.key } : {};
      // SCORE-008: the "Include test files" toggle (S.hsTests, SCORE-007).
      if (S.hsTests === true) filters.includeTests = true;
      return { selection: str(S.sel), tab: null, filters };
    }
    case 'file':
      return { selection: str(S.fsel), tab: str(S.ftab), filters: {} };
    case 'architecture':
      return { selection: str(S.node), tab: str(S.arch), filters: {} };
    case 'quality':
      return { selection: null, tab: str(S.qtab) ?? 'dup', filters: {} };
    case 'deps':
      return { selection: null, tab: str(S.depTab), filters: {} };
    default:
      return { selection: null, tab: null, filters: {} };
  }
}

/** The active privacy mode as the title bar derives it (main's, or the store's before main answers). */
export function activePrivacyMode(S = {}, privacyMode = null) {
  if (!privacyMode && S.llm === 'cli') {
    const name = { claude: 'Claude Code', codex: 'Codex' }[S.cli || 'claude'];
    return { mode: 'local_cli', label: 'Local CLI · ' + name, remote: true, provider: null, model: name };
  }
  return privacyModeFromState({ llm: S.llm, localProvider: S.localProvider, privacyMode });
}

/** The answer eyebrow: the title-bar badge's "method · provider · model". */
export const providerEyebrow = (privacyMode) => providerIndicator(privacyMode).label;

/** True when main reports no AI provider set up (the tab then links to Settings → LLM Provider). */
export const noProviderConfigured = (privacyMode) => privacyMode?.readiness === READINESS.NOT_CONFIGURED;

/** Starter questions for a screen: the "### Question?" headings of its help file's Common questions. */
export const starterQuestions = (screen) => screenHelp(screen).questions.map((q) => q.question);

/** A source chip: { key, source, label, metric } (metric: the glossary id for glossary chips). */
export function sourceChips(sources = [], labels = []) {
  return sources.map((source, i) => ({
    key: source,
    source,
    label: labels[i] ?? source,
    metric: source.startsWith('glossary:') ? source.slice('glossary:'.length) : null,
  }));
}
