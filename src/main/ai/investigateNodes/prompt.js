// Investigate prompts (epic 36 TOOLS-007). The wording lives in the prompt
// registry: 'investigate.system' (the rules and the question) and
// 'investigate.stepResult' (each tool result, and the message sent when the
// loop reaches a bound). This module only fills them in.
import { composePrompt } from '../prompts/promptRegistry.js';
import { INVESTIGATE_CANNOT_ANSWER, WITHHELD_BY_GUARD } from '../prompts/promptFormat.js';
import { investigateContext, emitStep } from './context.js';

export { INVESTIGATE_CANNOT_ANSWER, WITHHELD_BY_GUARD };

/** The opening messages for a question. */
export function buildInvestigateMessages({ question, maxToolCalls }) {
  return composePrompt('investigate.system', { question, maxToolCalls });
}

/** The text of one tool result as the model receives it. */
export function stepResultText({ seq, tool, status, rows, truncated, result }) {
  return composePrompt('investigate.stepResult', { seq, tool, status, rows, truncated, result }).map((m) => m.content).join('\n');
}

/** The message that tells the model the loop stopped and it must answer now. */
export function boundMessage({ bound, maxToolCalls }) {
  return composePrompt('investigate.stepResult', { bound, maxToolCalls });
}

export async function buildPromptNode(state, config) {
  const { limits } = investigateContext(config);
  emitStep(config, 'buildPrompt', state);
  return { messages: buildInvestigateMessages({ question: state.question, maxToolCalls: limits.maxToolCalls }) };
}
