// The help chatbot's prompt (epic 21 HELP-008, FR-146). The model gets only
// the screen's help, the glossary entries for the screen and the screen
// context (NFR-042), each labelled with the source marker it must cite, and
// is told to answer only from them and to say so when it can't. The wording,
// the markers and the "can't answer" sentence live in the prompt registry
// ('help.system', 'help.retry'; ../prompts/promptRegistry.js).
import { composePrompt } from '../prompts/promptRegistry.js';
import { CANNOT_ANSWER, SOURCE_MARKERS } from '../prompts/promptFormat.js';

/** What the model must say when the material does not answer the question; the source markers an answer cites. */
export { CANNOT_ANSWER, SOURCE_MARKERS };

/** The system message: the rules, then the material, one labelled block per source. */
export function buildSystemPrompt({ title, helpText, glossary = [], screenData = '' }) {
  return composePrompt('help.system', { title, helpText, glossary, screenData })[0].content;
}

/**
 * The messages for one question: system, the session's earlier turns on this
 * screen, then the question.
 * @param {{title: string, helpText: string, glossary: object[], screenData: string,
 *          history?: Array<{question: string, answer: string}>, question: string}} input
 */
export function buildHelpMessages({ history = [], question, title, helpText, glossary = [], screenData = '' }) {
  const messages = composePrompt('help.system', { title, helpText, glossary, screenData });
  for (const turn of history) {
    if (typeof turn?.question !== 'string' || typeof turn?.answer !== 'string') continue;
    messages.push({ role: 'user', content: turn.question }, { role: 'assistant', content: turn.answer });
  }
  messages.push({ role: 'user', content: question });
  return messages;
}

/** The correction sent with the one retry. */
export function buildRetryMessage() {
  return composePrompt('help.retry')[0].content;
}
