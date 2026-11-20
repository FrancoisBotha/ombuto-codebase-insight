// The help chatbot's prompt (epic 21 HELP-008, FR-146). The model gets only
// the screen's help, the glossary entries for the screen and the screen
// context (NFR-042), each labelled with the source marker it must cite, and
// is told to answer only from them and to say so when it can't.

/** What the model must say when the material does not answer the question. */
export const CANNOT_ANSWER = "I can't answer that from this screen's help or data.";

/** The source markers an answer cites. */
export const SOURCE_MARKERS = Object.freeze({
  help: '[help]',
  screenData: '[screen data]',
  glossary: (id) => `[glossary:${id}]`,
});

function glossaryBlock(m) {
  const lines = [`${m.name}: ${m.short}`, m.long];
  if (m.formula) lines.push(`Computed as: ${m.formula}`);
  return lines.join('\n');
}

/** The system message: the rules, then the material, one labelled block per source. */
export function buildSystemPrompt({ title, helpText, glossary = [], screenData = '' }) {
  const parts = [
    `You are the in-app help for the "${title}" screen of Codebase Insight.`,
    'Answer the question using only the material below: this screen\'s help, the glossary entries for this screen and the screen data. Do not use any other knowledge, and do not guess about the code.',
    `After each statement, mark the source it comes from: ${SOURCE_MARKERS.help} for this screen's help, [glossary:<id>] for a glossary entry (with its id), ${SOURCE_MARKERS.screenData} for the screen data. Every answer must have at least one marker.`,
    `If the material does not answer the question, say exactly: "${CANNOT_ANSWER}"`,
    'Keep the answer short and plain.',
  ];
  if (helpText) parts.push(`### Source ${SOURCE_MARKERS.help}: this screen's help\n${helpText}`);
  for (const m of glossary) parts.push(`### Source ${SOURCE_MARKERS.glossary(m.id)}\n${glossaryBlock(m)}`);
  if (screenData) parts.push(`### Source ${SOURCE_MARKERS.screenData}: what the screen shows now\n${screenData}`);
  return parts.join('\n\n');
}

/**
 * The messages for one question: system, the session's earlier turns on this
 * screen, then the question.
 * @param {{title: string, helpText: string, glossary: object[], screenData: string,
 *          history?: Array<{question: string, answer: string}>, question: string}} input
 */
export function buildHelpMessages({ history = [], question, ...material }) {
  const messages = [{ role: 'system', content: buildSystemPrompt(material) }];
  for (const turn of history) {
    if (typeof turn?.question !== 'string' || typeof turn?.answer !== 'string') continue;
    messages.push({ role: 'user', content: turn.question }, { role: 'assistant', content: turn.answer });
  }
  messages.push({ role: 'user', content: question });
  return messages;
}

/** The correction sent with the one retry. */
export function buildRetryMessage() {
  return [
    'Your answer had no source marker.',
    `Answer again from the material above only, marking each statement with ${SOURCE_MARKERS.help}, [glossary:<id>] or ${SOURCE_MARKERS.screenData}.`,
    `If the material does not answer the question, say exactly: "${CANNOT_ANSWER}"`,
  ].join(' ');
}
