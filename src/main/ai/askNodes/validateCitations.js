// Ask graph node 4: validateCitations. Parses the answer's citations
// leniently and checks each against raw_blob_content line counts for the
// cited blob. Invalid citations are kept, marked invalid.
import { parseCitations, validateCitationList } from '../citations.js';
import { askContext, emitStep } from './context.js';

export async function validateCitationsNode(state, config) {
  emitStep(config, 'validateCitations', state);
  const { db } = askContext(config);
  const snippets = state.snippets ?? [];
  const parsed = parseCitations(state.answer ?? '', snippets);
  const citations = validateCitationList(db, { commitSha: state.commitSha, citations: parsed, snippets });
  return { citations };
}
