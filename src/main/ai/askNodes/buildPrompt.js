// Ask graph node 2: buildPrompt. Numbers the snippets with path, short blob
// and line range, and asks for citations in one strict format. Repo content
// can hold prompt injection, so the system prompt tells the model to treat
// snippets as data. The wording lives in the prompt registry ('ask.system',
// ../prompts/promptRegistry.js); this node only fills it in.
import { composePrompt } from '../prompts/promptRegistry.js';
import { snippetHeader } from '../prompts/promptFormat.js';
import { emitStep } from './context.js';

export { snippetHeader };

const PROMPT_ID = 'ask.system';

/** The Ask system prompt as sent now (saved edits included). */
export function askSystemPrompt() {
  return composePrompt(PROMPT_ID, { question: '', snippets: [] })[0].content;
}

/** The shipped Ask system prompt (no edits). */
export const SYSTEM_PROMPT = composePrompt(PROMPT_ID, { question: '', snippets: [] }, { overrides: {} })[0].content;

/**
 * The chat messages for a question and its snippets.
 *
 * @param {{question: string, snippets: Array<{path: string, blobSha: string, startLine: number, endLine: number, text: string}>}} input
 * @returns {Array<{role: 'system'|'user', content: string}>}
 */
export function buildPrompt({ question, snippets = [] }) {
  return composePrompt(PROMPT_ID, { question, snippets });
}

export async function buildPromptNode(state, config) {
  emitStep(config, 'buildPrompt', state);
  return { messages: buildPrompt({ question: state.question, snippets: state.snippets ?? [] }) };
}
