// Ask graph node 1: retrieve (FR-062). Snippets for the question from the
// current commit of insight.db, packed into the caller's token budget. This is
// the lexical leg (epic 16 SEMRET-005): its snippets are tagged leg='lexical'.
// In hybrid mode the fuse node merges them with the semantic leg's; otherwise
// they go to the prompt as they are.
import { retrieve as retrieveSnippets } from '../retrieval.js';
import { askContext, emitStep } from './context.js';

export async function retrieveNode(state, config) {
  emitStep(config, 'retrieve', state);
  const ctx = askContext(config);
  const run = ctx.retrieve ?? retrieveSnippets;
  const r = run(ctx.db, {
    question: state.question,
    commitSha: state.commitSha,
    tokenBudget: ctx.tokenBudget,
    ...(ctx.scope ? { scope: ctx.scope } : {}),
  });
  const snippets = (r.snippets ?? []).map((s) => ({ ...s, leg: 'lexical', legs: ['lexical'] }));
  return { snippets, lexicalSnippets: snippets, filesRead: r.filesRead, linesRead: r.linesRead };
}
