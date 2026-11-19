// Ask graph node: semanticRetrieve (epic 16 SEMRET-005, FR-102). The semantic
// leg: embeds the question with the embedding model (inferenceClient.embed)
// and takes the top-k raw_code_chunk hits of the current snapshot as snippets
// tagged leg='semantic'. Emits 'Searched by meaning: N matches' once the
// search is done. If the question can't be embedded, the run falls back to
// lexical and says so.
import { semanticRetrieve } from '../semanticRetrieval.js';
import { askContext, emitStep } from './context.js';
import { emitLexicalFallback } from './routeRetrieval.js';

export function searchedByMeaningLabel(matches) {
  return `Searched by meaning: ${matches} matches`;
}

export async function semanticRetrieveNode(state, config) {
  const ctx = askContext(config);
  const { db, semantic, scope } = ctx;
  let r;
  try {
    r = await semanticRetrieve(db, {
      question: state.question,
      commitSha: state.commitSha,
      embed: semantic.embed,
      modelId: semantic.modelId,
      ...(Number.isFinite(semantic.topK) ? { topK: semantic.topK } : {}),
      ...(scope ? { scope } : {}),
    });
  } catch (err) {
    if (config?.signal?.aborted || err?.name === 'AbortError') throw err;
    emitLexicalFallback(config, state, { requestedMode: state.retrievalMode, reason: 'embed_failed' });
    return { retrievalMode: 'lexical', semanticSnippets: [] };
  }
  emitStep(config, 'semanticRetrieve', state, { matches: r.matches, label: searchedByMeaningLabel(r.matches) });
  return { semanticSnippets: r.snippets };
}

/** After the semantic leg: hybrid (or a fall back) runs the lexical leg too; semantic goes to fusion. */
export function afterSemantic(state) {
  return state.retrievalMode === 'semantic' ? 'fuse' : 'retrieve';
}
