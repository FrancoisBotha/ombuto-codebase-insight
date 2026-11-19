// Diagram graph node 6: store (FR-127). Writes the validated diagram and its
// citations to ai_diagram / ai_diagram_citation with provider, model, commit,
// skeleton hash, dropped count and, for a remote provider, the guard_log id of
// the request that produced it. Writes nothing outside ai_*.
import { insertDiagram } from '../diagramStore.js';
import { diagramContext, emitStep } from './context.js';

export async function storeNode(state, config) {
  emitStep(config, 'store', state);
  const { db, now } = diagramContext(config);
  const createdAt = now();
  const diagramId = insertDiagram(db, {
    commitSha: state.commitSha,
    kind: state.kind,
    scopeRef: state.scopeRef ?? '',
    question: state.kind === 'question' ? state.question : null,
    skeletonSha256: state.skeletonSha256,
    provider: state.provider,
    model: state.model,
    createdAt,
    diagram: state.diagram,
    droppedCount: state.dropped ?? 0,
    guardLogId: Number.isInteger(state.guardLogId) ? state.guardLogId : null,
    citations: state.citations ?? [],
  });
  return { diagramId, createdAt };
}
