// Guard decision requests waiting for the user (epic 11 GUARD-007, FR-069,
// FR-072). Main sends GUARD_DECISION_EVENT { type: 'request' } when a remote
// request has warn findings or needs "ask before each request" approval, and
// { type: 'closed' } when it is answered, times out or is aborted. Requests
// queue here and the dialog shows the first; the user's choice goes back over
// GUARD_DECISION_RESPOND through the data seam.
import { defineStore } from 'pinia';
import { computed, ref } from 'vue';
import { onGuardDecision, respondGuardDecision } from '../data/insightData.js';
import { GUARD_CHOICES, isDecisionRequest } from '../lib/guardDialogModel.js';

export const useGuardStore = defineStore('guard', () => {
  /** Pending requests, oldest first. */
  const queue = ref([]);
  const current = computed(() => queue.value[0] ?? null);
  let unsub = null;

  const drop = (requestId) => {
    queue.value = queue.value.filter((r) => r.requestId !== requestId);
  };

  function onEvent(ev) {
    if (isDecisionRequest(ev)) {
      if (!queue.value.some((r) => r.requestId === ev.requestId)) queue.value = [...queue.value, ev];
    } else if (ev?.type === 'closed' && typeof ev.requestId === 'string') {
      drop(ev.requestId);
    }
  }

  /** Subscribes once to this window's decision requests. */
  function start() {
    if (!unsub) unsub = onGuardDecision(onEvent);
  }

  function stop() {
    unsub?.();
    unsub = null;
    queue.value = [];
  }

  /** Answers the current request; anything other than a known choice cancels. */
  async function respond(choice) {
    const req = current.value;
    if (!req) return false;
    const answer = GUARD_CHOICES.includes(choice) ? choice : 'cancel';
    drop(req.requestId);
    return respondGuardDecision(req.requestId, answer);
  }

  return { queue, current, start, stop, respond, onEvent };
});
