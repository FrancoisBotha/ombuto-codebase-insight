// Ask graph node 2: buildPrompt. Numbers the snippets with path, short blob
// and line range, and asks for citations in one strict format. Repo content
// can hold prompt injection, so the system prompt tells the model to treat
// snippets as data. The wording lives in the prompt registry ('ask.system',
// ../prompts/promptRegistry.js); this node only fills it in.
//
// Context sources (epic 35 EGRS-009, ../askContextSources.js): when the
// question is about something a source covers (the destination inventory for
// "what external services does this call?"), the node adds the source's text
// to the prompt and its snippets (the call sites) in front of the retrieved
// ones. The source takes at most half the snippet budget; the retrieved
// snippets are repacked into what is left. Other questions are unchanged.
import { composePrompt } from '../prompts/promptRegistry.js';
import { snippetHeader } from '../prompts/promptFormat.js';
import { applyBudget } from '../retrieval.js';
import { gatherAskContext } from '../askContextSources.js';
import { askContext, emitStep } from './context.js';

export { snippetHeader };

const PROMPT_ID = 'ask.system';

/** The Ask system prompt as sent now (saved edits included). */
export function askSystemPrompt() {
  return composePrompt(PROMPT_ID, { question: '', snippets: [] })[0].content;
}

/** The shipped Ask system prompt (no edits). */
export const SYSTEM_PROMPT = composePrompt(PROMPT_ID, { question: '', snippets: [] }, { overrides: {} })[0].content;

/**
 * The chat messages for a question, its snippets and any context sources.
 *
 * @param {{question: string, snippets: Array<{path: string, blobSha: string, startLine: number, endLine: number, text: string}>,
 *          contextSources?: Array<{id: string, label: string, text: string}>}} input
 * @returns {Array<{role: 'system'|'user', content: string}>}
 */
export function buildPrompt({ question, snippets = [], contextSources = [] }) {
  return composePrompt(PROMPT_ID, { question, snippets, contextSources });
}

const overlaps = (a, b) => a.path === b.path && a.startLine <= b.endLine && b.startLine <= a.endLine;

/** Source snippets first, then the retrieved ones that don't repeat them, in the budget left. */
function withContextSnippets(retrieved, context, tokenBudget) {
  if (!context.snippets.length) return retrieved;
  const rest = retrieved.filter((s) => !context.snippets.some((c) => overlaps(c, s)));
  const left = Math.max(0, (Number.isFinite(tokenBudget) ? tokenBudget : 0) - context.tokensUsed);
  return [...context.snippets, ...(left > 0 ? applyBudget(rest, left).snippets : [])];
}

export async function buildPromptNode(state, config) {
  emitStep(config, 'buildPrompt', state);
  const ctx = config?.configurable?.ask ? askContext(config) : {};
  const retrieved = state.snippets ?? [];
  let context = { sources: [], snippets: [], tokensUsed: 0 };
  if (ctx.db) {
    try {
      context = (ctx.gatherContext ?? gatherAskContext)(ctx.db, {
        question: state.question,
        commitSha: state.commitSha,
        tokenBudget: ctx.tokenBudget,
        allowlist: ctx.egressAllowlist ?? [],
      });
    } catch {
      // A context source that fails leaves the question as it would be without it.
    }
  }
  if (!context.sources.length) return { messages: buildPrompt({ question: state.question, snippets: retrieved }) };
  const snippets = withContextSnippets(retrieved, context, ctx.tokenBudget);
  return {
    messages: buildPrompt({ question: state.question, snippets, contextSources: context.sources }),
    snippets,
    filesRead: new Set(snippets.map((s) => s.path)).size,
    linesRead: snippets.reduce((n, s) => n + (s.endLine - s.startLine + 1), 0),
  };
}
