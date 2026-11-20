// Help graph node 2: buildContext. Gets the screen context (HELP-007: the
// bounded summary main builds from the query modules, NFR-042) for the
// screen descriptor and builds the prompt from the help, the screen's glossary
// entries, that context, the session's earlier turns and the question. A
// screen with no context (Welcome, Settings, no repo open) is answered from
// the help and glossary alone.
import { buildHelpMessages } from './prompt.js';
import { emitStep, helpContext } from './context.js';

export async function buildContextNode(state, config) {
  emitStep(config, 'buildContext', state);
  const { getScreenContext } = helpContext(config);
  let screenData = '';
  if (typeof getScreenContext === 'function') {
    try {
      const context = await getScreenContext({ ...(state.descriptor ?? {}), screen: state.screen });
      screenData = typeof context?.text === 'string' ? context.text.trim() : '';
    } catch {
      screenData = '';
    }
  }
  const messages = buildHelpMessages({
    title: state.title,
    helpText: state.helpText,
    glossary: state.glossary,
    screenData,
    history: state.history ?? [],
    question: state.question,
  });
  return { screenData, messages };
}
