// Ask graph node 6: store (FR-064). Writes the answer and its citations to
// ai_answer / ai_citation with provider, model and commit, and, for a remote
// answer, the guard_log id of its request (NULL for local providers), and the
// retrieval mode the answer used (SEMRET-005). Writes nothing outside ai_*.
import { insertAnswer } from '../answerStore.js';
import { askContext, emitStep } from './context.js';

export async function storeNode(state, config) {
  emitStep(config, 'store', state);
  const { db, now } = askContext(config);
  const answerId = insertAnswer(db, {
    commitSha: state.commitSha,
    question: state.question,
    answerMd: state.answer ?? '',
    provider: state.provider,
    model: state.model,
    createdAt: now(),
    guardLogId: Number.isInteger(state.guardLogId) ? state.guardLogId : null,
    retrievalMode: state.retrievalMode ?? 'lexical',
    citations: state.citations ?? [],
  });
  return { answerId };
}
