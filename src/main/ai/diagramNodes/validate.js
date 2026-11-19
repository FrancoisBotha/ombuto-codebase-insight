// Diagram graph node 5: validate (FR-121, NFR-034). Parses the reply as the
// kind's JSON output. Invalid JSON gets exactly one retry: the reply and the
// reason go back to the model and the graph returns to generate. A second
// invalid reply fails the run with the reason. Valid JSON goes through the
// validator, which drops every ID not in the skeleton and every citation that
// does not resolve to real raw_* lines, and counts what it dropped.
import { parseDiagramOutput } from '../../../shared/diagrams/aiDiagramContract.js';
import { validateDiagram } from '../diagramValidator.js';
import { buildRetryMessage } from './prompt.js';
import { DiagramError, MAX_DIAGRAM_ATTEMPTS, diagramContext, emit, emitStep } from './context.js';

/** Where validate goes next: back to generate for the one retry, else store. */
export function afterValidate(state) {
  return state.retryReason ? 'generate' : 'store';
}

export async function validateNode(state, config) {
  if ((state.attempt ?? 1) === 1) emitStep(config, 'validate', state);
  const { db } = diagramContext(config);
  const parsed = parseDiagramOutput(state.kind, state.reply ?? '');
  if (!parsed.ok) {
    const attempt = state.attempt ?? 1;
    if (attempt >= MAX_DIAGRAM_ATTEMPTS) {
      throw new DiagramError(`The model did not return valid JSON after one retry: ${parsed.reason}.`, 'invalid_json');
    }
    emit(config, { type: 'retry', attempt: attempt + 1, reason: parsed.reason });
    return {
      attempt: attempt + 1,
      retryReason: parsed.reason,
      messages: [...state.messages, { role: 'assistant', content: state.reply ?? '' }, { role: 'user', content: buildRetryMessage(parsed.reason) }],
    };
  }
  const { diagram, dropped, droppedItems, citations } = validateDiagram(db, {
    commitSha: state.commitSha,
    kind: state.kind,
    skeleton: state.skeletonData,
    output: parsed.value,
  });
  return { retryReason: null, diagram, dropped, droppedItems, citations };
}
