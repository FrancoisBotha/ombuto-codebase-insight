// The guard decision round trip (epic 11 GUARD-005, FR-069, FR-072).
//
// When the guarded send path (./guardedSend.js) needs the user — a warn
// finding, or the Direct API's "Show exactly what will be sent and ask before
// each request" — it calls confirm(request). The broker sends the window whose
// Ask it is a decision request on GUARD_DECISION_EVENT and waits for that
// window's answer (GUARD_DECISION_RESPOND): send_redacted | send_anyway |
// cancel. A timeout, the window closing, the Ask being aborted or the app
// quitting all cancel; so does a window that is already gone.
//
// What the renderer gets (and nothing else from the request):
//   requestId, askRequestId, provider, model, requestKind, decision, reason,
//   askBeforeEachRequest, choices, timeoutMs;
//   findings, each with an in-context excerpt from the message it is in. The
//     match is the finding's excerpt (for a secret, the masked preview), and
//     any secret inside the surrounding context is shown as its masked
//     preview too, so a secret value never reaches the renderer through a
//     neighbouring finding;
//   redactedPreview — what "Send redacted" would send (every flagged span
//     redacted);
//   payload — only with "ask before each request": exactly what "Send anyway"
//     would send (redact-action spans still redacted). Otherwise null.
// API keys are never part of a request (they live in the provider clients).
import crypto from 'node:crypto';
import { IPC } from '../../../shared/ipcChannels.js';
import { CONFIRM_CHOICES } from './guardedSend.js';

/** How long a decision waits for the user before it is cancelled. */
export const DEFAULT_DECISION_TIMEOUT_MS = 5 * 60 * 1000;
/** Characters of context on each side of a finding. */
export const CONTEXT_RADIUS = 80;

const toMessages = (messages) =>
  Array.isArray(messages) ? messages.map((m) => ({ role: String(m?.role ?? 'user'), content: typeof m?.content === 'string' ? m.content : '' })) : [];

const validSpan = (f) => f?.span && Number.isInteger(f.span.start) && Number.isInteger(f.span.end) && f.span.end >= f.span.start;

/**
 * text[from, to) with every secret span in it replaced by its masked excerpt.
 * A secret that straddles an edge is replaced whole, never cut.
 */
function maskedSlice(text, from, to, secrets) {
  let out = '';
  let pos = from;
  for (const s of secrets) {
    if (s.span.end <= pos || s.span.start >= to) continue;
    if (s.span.start > pos) out += text.slice(pos, s.span.start);
    out += s.excerpt ?? '[REDACTED:secret]';
    pos = Math.max(pos, s.span.end);
  }
  if (pos < to) out += text.slice(pos, to);
  return out;
}

/**
 * Each finding with context: { before, match, after } from the message it was
 * found in. Secrets in the context are masked.
 *
 * @param {Array<{tier: string, rule: string, action: string, span: {start: number, end: number}, excerpt?: string, message?: number}>} findings
 * @param {Array<{role: string, content: string}>} originalMessages  the messages the spans index into
 * @param {number} [radius]
 */
export function findingsInContext(findings, originalMessages, radius = CONTEXT_RADIUS) {
  const messages = toMessages(originalMessages);
  const list = Array.isArray(findings) ? findings : [];
  const secretsByMessage = new Map();
  for (const f of list) {
    if (f?.tier !== 'secret' || !validSpan(f)) continue;
    const key = f.message ?? 0;
    if (!secretsByMessage.has(key)) secretsByMessage.set(key, []);
    secretsByMessage.get(key).push(f);
  }
  for (const arr of secretsByMessage.values()) arr.sort((a, b) => a.span.start - b.span.start);

  return list.map((f) => {
    const out = {
      tier: f?.tier,
      rule: f?.rule,
      action: f?.action,
      message: Number.isInteger(f?.message) ? f.message : 0,
      span: validSpan(f) ? { start: f.span.start, end: f.span.end } : null,
      excerpt: typeof f?.excerpt === 'string' ? f.excerpt : '',
      context: { before: '', match: typeof f?.excerpt === 'string' ? f.excerpt : '', after: '' },
    };
    const text = messages[out.message]?.content;
    if (!out.span || typeof text !== 'string') return out;
    const start = Math.min(out.span.start, text.length);
    const end = Math.min(out.span.end, text.length);
    const others = (secretsByMessage.get(out.message) ?? []).filter((s) => s !== f);
    out.context = {
      before: maskedSlice(text, Math.max(0, start - radius), start, others),
      match: f.tier === 'secret' ? out.excerpt : maskedSlice(text, start, end, others),
      after: maskedSlice(text, end, Math.min(text.length, end + radius), others),
    };
    return out;
  });
}

/**
 * @param {object} [deps]
 * @param {number} [deps.timeoutMs]
 * @param {() => string} [deps.newId]
 * @param {typeof setTimeout} [deps.setTimer]
 * @param {typeof clearTimeout} [deps.clearTimer]
 * @param {number} [deps.contextRadius]
 */
export function createGuardDecisionBroker({
  timeoutMs = DEFAULT_DECISION_TIMEOUT_MS,
  newId = () => `guard-${crypto.randomUUID()}`,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  contextRadius = CONTEXT_RADIUS,
} = {}) {
  /** requestId → { senderId, sender, finish } */
  const pending = new Map();

  const usable = (sender) => sender && typeof sender.send === 'function' && !(typeof sender.isDestroyed === 'function' && sender.isDestroyed());
  const send = (sender, payload) => {
    if (!usable(sender)) return false;
    try {
      sender.send(IPC.GUARD_DECISION_EVENT, payload);
      return true;
    } catch {
      return false;
    }
  };

  /**
   * The guarded send path's confirm callback: resolves with the user's choice,
   * or 'cancel'. Never rejects.
   *
   * @param {object} request  from guardedSend: provider, model, requestKind, decision, reason, findings,
   *                          messages, redactedMessages, originalMessages, askBeforeEachRequest, signal
   * @param {{requestId?: string, sender: object}} context  the Ask's request id and its window's webContents
   */
  function confirm(request, { requestId: askRequestId = null, sender } = {}) {
    const signal = request?.signal;
    if (!usable(sender) || signal?.aborted) return Promise.resolve('cancel');
    const requestId = newId();
    const askBefore = request?.askBeforeEachRequest === true;
    const event = {
      type: 'request',
      requestId,
      askRequestId: typeof askRequestId === 'string' ? askRequestId : null,
      provider: request?.provider ?? null,
      model: request?.model ?? null,
      requestKind: request?.requestKind ?? 'ask',
      decision: request?.decision ?? 'warn',
      reason: typeof request?.reason === 'string' ? request.reason : '',
      askBeforeEachRequest: askBefore,
      findings: findingsInContext(request?.findings, request?.originalMessages, contextRadius),
      redactedPreview: toMessages(request?.redactedMessages),
      payload: askBefore ? toMessages(request?.messages) : null,
      choices: [...CONFIRM_CHOICES],
      timeoutMs,
    };

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      const onAbort = () => finish('cancel', 'cancelled');
      function finish(choice, reason) {
        if (settled) return;
        settled = true;
        pending.delete(requestId);
        if (timer !== null) clearTimer(timer);
        signal?.removeEventListener?.('abort', onAbort);
        send(sender, { type: 'closed', requestId, choice, reason });
        resolve(choice);
      }
      pending.set(requestId, { senderId: sender.id, sender, finish });
      timer = setTimer(() => finish('cancel', 'timeout'), timeoutMs);
      signal?.addEventListener?.('abort', onAbort, { once: true });
      sender.once?.('destroyed', () => finish('cancel', 'window_closed'));
      if (!send(sender, event)) finish('cancel', 'window_closed');
    });
  }

  return {
    confirm,

    /**
     * GUARD_DECISION_RESPOND: true when `choice` answered a pending request
     * that was sent to this window.
     */
    respond(sender, requestId, choice) {
      const entry = typeof requestId === 'string' ? pending.get(requestId) : undefined;
      if (!entry || entry.senderId !== sender?.id || !CONFIRM_CHOICES.includes(choice)) return false;
      entry.finish(choice, 'answered');
      return true;
    },

    /** Decisions waiting for an answer (tests, diagnostics). */
    pendingCount: () => pending.size,

    /** App quit: cancels every pending decision. */
    dispose() {
      for (const entry of [...pending.values()]) entry.finish('cancel', 'cancelled');
    },
  };
}
