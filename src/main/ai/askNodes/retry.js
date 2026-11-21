// Ask graph node 5: retry, run at most once when no citation is valid. Adds
// the first answer and a correction message to the conversation and sends
// the graph back to generate. The correction's wording lives in the prompt
// registry ('ask.retry', ../prompts/promptRegistry.js).
import { composePrompt } from '../prompts/promptRegistry.js';
import { emitStep } from './context.js';

/** Most generations per question: the first answer plus one retry. */
export const MAX_ATTEMPTS = 2;

/** True when the graph should retry: no valid citation, snippets to cite, and no retry yet. */
export function shouldRetry(state) {
  const valid = (state.citations ?? []).some((c) => c.isValid);
  return !valid && (state.snippets ?? []).length > 0 && (state.attempt ?? 1) < MAX_ATTEMPTS;
}

/** The correction message for an answer whose citations were all invalid (or missing). */
export function buildCorrectionMessage({ citations = [], snippets = [] }) {
  return composePrompt('ask.retry', { citations, snippets })[0].content;
}

export async function retryNode(state, config) {
  emitStep(config, 'retry', state);
  return {
    attempt: (state.attempt ?? 1) + 1,
    messages: [...state.messages, { role: 'assistant', content: state.answer ?? '' }, ...composePrompt('ask.retry', state)],
  };
}
