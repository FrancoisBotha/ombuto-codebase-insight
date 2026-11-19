// Ask graph node 5: retry, run at most once when no citation is valid. Adds
// the first answer and a correction message to the conversation and sends
// the graph back to generate.
import { CITATION_FORMAT, formatCitation } from '../citations.js';
import { emitStep } from './context.js';
import { snippetHeader } from './buildPrompt.js';

/** Most generations per question: the first answer plus one retry. */
export const MAX_ATTEMPTS = 2;

/** True when the graph should retry: no valid citation, snippets to cite, and no retry yet. */
export function shouldRetry(state) {
  const valid = (state.citations ?? []).some((c) => c.isValid);
  return !valid && (state.snippets ?? []).length > 0 && (state.attempt ?? 1) < MAX_ATTEMPTS;
}

/** The correction message for an answer whose citations were all invalid (or missing). */
export function buildCorrectionMessage({ citations = [], snippets = [] }) {
  const lines = [];
  if (citations.length) {
    lines.push(`None of your citations point at real lines: ${citations.map(formatCitation).join(', ')}.`);
  } else {
    lines.push('Your answer had no citations.');
  }
  lines.push(`Answer again, citing only lines from these snippets, in the format ${CITATION_FORMAT}:`);
  snippets.forEach((s, i) => lines.push(`- ${snippetHeader(i + 1, s)}`));
  return lines.join('\n');
}

export async function retryNode(state, config) {
  emitStep(config, 'retry', state);
  return {
    attempt: (state.attempt ?? 1) + 1,
    messages: [
      ...state.messages,
      { role: 'assistant', content: state.answer ?? '' },
      { role: 'user', content: buildCorrectionMessage(state) },
    ],
  };
}
