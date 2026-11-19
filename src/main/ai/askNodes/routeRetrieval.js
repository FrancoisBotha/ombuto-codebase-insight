// Ask graph entry node: routeRetrieval (epic 16 SEMRET-005, FR-102). Picks
// the retrieval legs for the requested mode: lexical runs only retrieve,
// semantic runs only semanticRetrieve, hybrid runs both and fuses them. When
// semantic or hybrid is requested but no embedding model is available or this
// snapshot has no vectors, it falls back to lexical and says so in a thinking
// step. A lexical request emits nothing, so Ask stays exactly as in Epic 10.
import { SEMANTIC_UNAVAILABLE, semanticStatus } from '../semanticRetrieval.js';
import { askContext, emitStep } from './context.js';

/** Reports a fall back to lexical retrieval (a thinking step). */
export function emitLexicalFallback(config, state, { requestedMode, reason }) {
  emitStep(config, 'routeRetrieval', state, { requestedMode, reason, label: SEMANTIC_UNAVAILABLE[reason] });
}

export async function routeRetrievalNode(state, config) {
  const { db, retrievalMode: requestedMode = 'lexical', semantic } = askContext(config);
  if (requestedMode === 'lexical') return { retrievalMode: 'lexical' };
  const status = semanticStatus(db, { commitSha: state.commitSha, semantic });
  if (!status.available) {
    emitLexicalFallback(config, state, { requestedMode, reason: status.reason });
    return { retrievalMode: 'lexical' };
  }
  return { retrievalMode: requestedMode };
}

/** The first retrieval leg for the routed mode. */
export function firstLeg(state) {
  return state.retrievalMode === 'lexical' ? 'retrieve' : 'semanticRetrieve';
}
