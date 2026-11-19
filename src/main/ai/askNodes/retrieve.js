// Ask graph node 1: retrieve (FR-062). Snippets for the question from the
// current commit of insight.db, packed into the caller's token budget. Epic 16
// adds a semantic leg next to this node.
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
  return { snippets: r.snippets, filesRead: r.filesRead, linesRead: r.linesRead };
}
