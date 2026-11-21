// Narrative graph node 5: store. Writes the validated narrative to
// ai_report_narrative for the model's commit and section set, replacing any
// earlier one (Regenerate), with provider, model and the guard_log id of the
// request (NULL for local providers).
import { narrativeSectionsKey, saveNarrative } from '../reportNarrativeStore.js';
import { emitStep, narrativeContext } from './context.js';

export async function storeNode(state, config) {
  emitStep(config, 'store', state);
  const { db, model, now } = narrativeContext(config);
  const sectionsKey = narrativeSectionsKey(model.options?.sections ?? [], model.options?.includeNames === true);
  const stored = saveNarrative(db, {
    commitSha: model.commitSha,
    sectionsKey,
    provider: state.provider,
    model: state.model,
    text: state.text,
    guardLogId: state.guardLogId,
    createdAt: now(),
  });
  return { stored };
}
