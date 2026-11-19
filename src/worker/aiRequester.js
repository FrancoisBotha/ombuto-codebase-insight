// The worker's side of the worker-to-main AI request path (AIEXP-002, epic 12
// §8). The AI enrichment stage never talks to a provider: it posts an
// AI_REQUEST to main over the worker's port and waits for main's AI_RESPONSE.
// Main builds the prompt, picks the active provider, runs the outbound guard
// and stores the result, so API keys and provider clients stay in main.
//
// request() never rejects: a timeout, a post that throws or a dropped request
// comes back as `{ ok: false, error }`, which the stage records as a warning.
import crypto from 'node:crypto';
import { WORKER_MSG } from '../shared/ipcChannels.js';

/**
 * How long one request may take. Generation on a local model can be slow; a
 * request main never answers (a lost message) must still end the stage.
 */
export const DEFAULT_AI_REQUEST_TIMEOUT_MS = 10 * 60_000;

const errorMessage = (err) => (err instanceof Error ? err.message || String(err) : String(err));

/**
 * @param {(msg: object) => void} post  posts a message to main
 * @param {{timeoutMs?: number, newId?: () => string}} [options]
 */
export function createAiRequester(post, { timeoutMs = DEFAULT_AI_REQUEST_TIMEOUT_MS, newId = () => crypto.randomUUID() } = {}) {
  if (typeof post !== 'function') throw new TypeError('createAiRequester needs post(msg)');
  /** requestId → { resolve, timer } */
  const pending = new Map();

  const settle = (requestId, answer) => {
    const entry = pending.get(requestId);
    if (!entry) return false;
    pending.delete(requestId);
    clearTimeout(entry.timer);
    entry.resolve(answer);
    return true;
  };

  return {
    /**
     * Sends one request to main.
     * @param {{kind: string, [key: string]: unknown}} payload  plain, structured-cloneable fields
     * @returns {Promise<{ok: true, [key: string]: unknown} | {ok: false, error: string}>}
     */
    request(payload) {
      const requestId = newId();
      return new Promise((resolve) => {
        const timer = setTimeout(
          () => settle(requestId, { ok: false, error: `The AI service did not answer within ${Math.round(timeoutMs / 1000)} s.` }),
          timeoutMs,
        );
        pending.set(requestId, { resolve, timer });
        try {
          post({ ...payload, type: WORKER_MSG.AI_REQUEST, requestId });
        } catch (err) {
          settle(requestId, { ok: false, error: `The request could not be sent to the AI service: ${errorMessage(err)}` });
        }
      });
    },

    /** Routes an AI_RESPONSE to its request. Returns false for an unknown or stale request id. */
    handleResponse(msg) {
      if (!msg || typeof msg.requestId !== 'string') return false;
      const { type: _type, requestId, ...rest } = msg;
      const answer =
        rest.ok === true ? rest : { ok: false, error: typeof rest.error === 'string' && rest.error !== '' ? rest.error : 'The AI request failed.' };
      return settle(requestId, answer);
    },

    /** Requests still waiting for main. */
    pendingCount: () => pending.size,
  };
}
