// Prompts for the AI diagram graph (epic 18 AIDIAG-002). The model gets the
// skeleton (IDs, kinds, code names, lines) and the snippets behind it, and is
// told to answer with JSON in the kind's output schema, using only the IDs
// given. Repo content can carry prompt injection, so the snippets are marked
// as data. The task and output schema of each kind are registered with the
// graph as DIAGRAM_KIND_SPECS (../diagramGraph.js). When the skeleton was cut
// to the provider's cap, the prompt says how much of it is shown.
//
// The wording lives in the prompt registry ('diagram.system', 'diagram.<kind>'
// and 'diagram.retry'; ../prompts/promptRegistry.js); this module only fills
// it in.
import { AI_DIAGRAM_KINDS } from '../../../shared/diagrams/aiDiagramContract.js';
import { composePrompt, defaultPartText } from '../prompts/promptRegistry.js';
import { truncationLine } from '../prompts/promptFormat.js';

export { truncationLine };

/** The shipped task the model is given, per diagram kind (registered with the graph as DIAGRAM_KIND_SPECS). */
export const DIAGRAM_TASKS = Object.freeze(Object.fromEntries(AI_DIAGRAM_KINDS.map((kind) => [kind, defaultPartText(`diagram.${kind}`, 'task')])));

export function buildSystemMessage(kind) {
  return composePrompt('diagram.system', { kind })[0].content;
}

export function buildUserMessage({ kind, question, skeleton, snippets = [] }) {
  return composePrompt(`diagram.${kind}`, {
    question,
    title: skeleton.title,
    completeness: skeleton.completeness,
    elements: skeleton.elements,
    edges: skeleton.edges,
    snippets,
  })[0].content;
}

export function buildDiagramMessages(state) {
  return [
    ...composePrompt('diagram.system', { kind: state.kind }),
    { role: 'user', content: buildUserMessage({ ...state, skeleton: state.skeletonData }) },
  ];
}

/** The message sent with the one retry after an invalid reply (FR-121). */
export function buildRetryMessage(reason) {
  return composePrompt('diagram.retry', { reason })[0].content;
}
