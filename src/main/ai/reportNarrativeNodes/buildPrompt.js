// Narrative graph node 1: buildPrompt. Serialises the report model for the
// selected sections (./prompt.js promptModel: metrics, file paths and package
// / rule names only, never code or secret values) and builds the messages.
// A report with no available section to summarise fails with no_report.
import { buildNarrativeMessages, promptModel } from './prompt.js';
import { NarrativeError, emitStep, narrativeContext } from './context.js';

export async function buildPromptNode(state, config) {
  emitStep(config, 'buildPrompt', state);
  const { model } = narrativeContext(config);
  const data = promptModel(model);
  if (Object.keys(data.sections).length === 0) {
    throw new NarrativeError('Select at least one report section with data to summarise.', 'no_report');
  }
  return { data, messages: buildNarrativeMessages(data) };
}
