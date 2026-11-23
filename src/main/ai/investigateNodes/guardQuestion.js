// Investigate node 1: guardQuestion. Before any tool runs, a remote
// provider's guard checks the question (deny list, secrets, PII, the LLM tier
// when on). A blocked question ends the run with the guard's error, and
// guard_log gets a 'blocked' row (request_kind ask); otherwise nothing is
// logged here, because the generate request that follows logs itself. Local
// providers skip the guard, as in Ask.
import { ProviderError } from '../providers/provider.js';
import { GUARD_ERROR_CODES } from '../guard/guardedSend.js';
import { investigateContext, emitStep } from './context.js';

export async function guardQuestionNode(state, config) {
  const { provider, remote } = investigateContext(config);
  if (!remote) return {};
  emitStep(config, 'guardQuestion', state);
  const g = await provider.guardText({ text: state.question, requestKind: 'ask', log: 'blocked', signal: config?.signal });
  if (g.decision === 'withheld') {
    throw new ProviderError(g.reason || 'Blocked, not sent.', {
      code: g.action === 'failed_closed' ? GUARD_ERROR_CODES.FAILED_CLOSED : GUARD_ERROR_CODES.BLOCKED,
      provider: provider.describe()?.provider,
      guardLogId: g.guardLogId,
      reason: g.reason,
    });
  }
  return {};
}
