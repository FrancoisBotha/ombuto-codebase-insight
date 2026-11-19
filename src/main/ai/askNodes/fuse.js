// Ask graph node: fuse (epic 16 SEMRET-005, FR-102). Runs in semantic and
// hybrid mode. Merges the legs' ranked snippets by reciprocal-rank fusion
// (semantic list first on ties), merges duplicate or overlapping line ranges
// in one file into one snippet that keeps both leg tags, and packs the result
// into the same snippet budget as the lexical leg (sized by ../snippetBudget.js).
import { fuseSnippets } from '../semanticRetrieval.js';
import { askContext } from './context.js';

export async function fuseNode(state, config) {
  const { db, tokenBudget } = askContext(config);
  const lists = [{ leg: 'semantic', snippets: state.semanticSnippets ?? [] }];
  if (state.retrievalMode === 'hybrid') lists.push({ leg: 'lexical', snippets: state.lexicalSnippets ?? [] });
  const r = fuseSnippets(db, lists, { tokenBudget });
  return { snippets: r.snippets, filesRead: r.filesRead, linesRead: r.linesRead };
}

/** After the lexical leg: hybrid goes to fusion; lexical (or a fall back) goes straight to the prompt. */
export function afterLexical(state) {
  return state.retrievalMode === 'hybrid' ? 'fuse' : 'buildPrompt';
}
