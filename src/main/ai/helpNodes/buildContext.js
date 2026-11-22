// Help graph node 2: buildContext. Gets the screen context (HELP-007: the
// bounded summary main builds from the query modules, NFR-042) for the
// screen descriptor. The guard composes the prompt after resolving the
// provider and its context budget. A
// screen with no context (Welcome, Settings, no repo open) is answered from
// the help and glossary alone.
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
  // The guard resolves the active provider and its budget before composition.
  return { screenData };
}
