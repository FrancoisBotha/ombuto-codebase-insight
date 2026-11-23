// Investigate node: retry (TOOLS-008, closeout of epic 36). As Ask does
// (../askNodes/retry.js), Investigate re-asks once when an answer built on
// tool steps has no valid citation, or names files without citing lines that
// the results give for them (lineHints): the first answer and a correction
// ('investigate.retry', naming the steps the model can cite) are added to the
// conversation and the graph goes back to generate for a final turn (tool
// calls in it are ignored). The second answer is validated and stored, valid
// or not. A CANNOT_ANSWER answer, or one with no steps, is not re-asked.
import { composePrompt } from '../prompts/promptRegistry.js';
import { INVESTIGATE_CANNOT_ANSWER } from './prompt.js';
import { emitStep } from './context.js';
import { formatCitation } from '../citations.js';

/**
 * True when the answer should be asked again: steps ran, it isn't CANNOT_ANSWER, no retry yet, and either no citation
 * is valid or it names files with no line citation while the results give lines for them.
 */
export function shouldRetryInvestigate(state) {
  if (state.retried || state.cancelled) return false;
  if ((state.steps ?? []).length === 0) return false;
  if (typeof state.answer === 'string' && state.answer.includes(INVESTIGATE_CANNOT_ANSWER)) return false;
  return state.unverified === true || (state.lineHints ?? []).length > 0;
}

/** The invalid citations as the answer wrote them: step citations and code citations. */
function invalidCitations(state) {
  const steps = (state.stepCitations ?? []).filter((c) => !c.isValid).map((c) => c.raw);
  const code = (state.citations ?? []).filter((c) => !c.isValid).map((c) => c.raw ?? formatCitation(c));
  return [...new Set([...steps, ...code])];
}

export async function retryNode(state, config) {
  emitStep(config, 'retry', state);
  const correction = composePrompt('investigate.retry', { invalid: invalidCitations(state), lineHints: state.lineHints ?? [], steps: state.steps ?? [] });
  return {
    retried: true,
    final: true,
    pendingCalls: [],
    messages: [...state.messages, { role: 'assistant', content: state.answer ?? '' }, ...correction],
  };
}

/** After validate: retry once, else store. */
export function afterValidate(state) {
  return shouldRetryInvestigate(state) ? 'retry' : 'store';
}
