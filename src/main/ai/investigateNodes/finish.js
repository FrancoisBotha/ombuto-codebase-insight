// Investigate nodes after the loop (epic 36 TOOLS-007):
//
//   limit     the loop reached a bound (8 calls, 2 minutes or the tool-output
//             budget): the model is told, through 'investigate.stepResult',
//             to stop calling tools and answer with what it has; the next
//             generate is the final one.
//   validate  checks the answer's code citations (path:line, as in Ask) and
//             step citations ([step:N]); unsupported claims are marked
//             unverified (../investigateCitations.js). When the answer cites
//             no valid lines, it also lists the lines the results give for
//             the files it names (lineHints, for the retry).
//   store     writes the answer (ai_answer, mode 'investigate'), its code
//             citations (ai_citation) and its steps (ai_tool_call) on the AI
//             service's writer, in one transaction. Writes nothing outside ai_*.
import { insertAnswer } from '../answerStore.js';
import { investigateLineHints, validateInvestigateCitations } from '../investigateCitations.js';
import { boundMessage } from './prompt.js';
import { investigateContext, emitStep, reachedBound } from './context.js';

export async function limitNode(state, config) {
  const ctx = investigateContext(config);
  const bound = reachedBound(state, ctx) ?? 'calls';
  emitStep(config, 'limit', state, { bound });
  return {
    bound,
    final: true,
    pendingCalls: [],
    messages: [...state.messages, ...boundMessage({ bound, maxToolCalls: ctx.limits.maxToolCalls })],
  };
}

export async function validateNode(state, config) {
  emitStep(config, 'validate', state);
  const { db } = investigateContext(config);
  const steps = (state.steps ?? []).map((s) => ({ seq: s.seq, resultText: s.sentText }));
  const v = validateInvestigateCitations(db, { answer: state.answer ?? '', commitSha: state.commitSha, steps });
  // TOOLS-008: the lines the results give for the files the answer names, for the retry when it cites none.
  const lineHints = v.citations.some((c) => c.isValid) ? [] : investigateLineHints(state.answer ?? '', state.steps ?? []);
  return { citations: v.citations, stepCitations: v.stepCitations, claims: v.claims, unverified: v.unverified, lineHints };
}

export async function storeNode(state, config) {
  emitStep(config, 'store', state);
  const { db, now } = investigateContext(config);
  const answerId = insertAnswer(db, {
    commitSha: state.commitSha,
    question: state.question,
    answerMd: state.answer ?? '',
    provider: state.provider,
    model: state.model,
    createdAt: now(),
    guardLogId: Number.isInteger(state.guardLogId) ? state.guardLogId : null,
    mode: 'investigate',
    citations: state.citations ?? [],
    toolCalls: state.steps ?? [],
  });
  return { answerId };
}
