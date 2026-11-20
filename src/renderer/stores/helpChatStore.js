// Help chat state (epic 21 HELP-009, FR-146): the "Ask about this screen"
// conversation. Lives in a store so an answer keeps streaming while the panel
// is closed or another tab is shown. History is per repo and screen, in memory
// for the session only (nothing is stored; main keeps its own copy for the
// prompt). Everything goes through the data seam: askHelp / cancelHelp /
// onHelpEvent (HELP-008).
import { defineStore } from 'pinia';
import { computed, reactive, ref } from 'vue';
import { askHelp, cancelHelp, onHelpEvent } from '../data/insightData.js';
import { helpStepLabel } from '../lib/helpChatModel.js';

let turnSeq = 0;

export const useHelpChatStore = defineStore('helpChat', () => {
  /** `${repoKey}|${screen}` → turns, oldest first. */
  const threads = reactive({});
  /** The running question: { requestId, turn } or null. */
  const running = ref(null);
  /** True between pressing Ask and main's reply. */
  const starting = ref(false);
  /** Set when main replied no-provider; cleared when the provider becomes ready. */
  const noProvider = ref(false);
  /** Composer text, per thread key. */
  const drafts = reactive({});
  let unsub = null;

  const busy = computed(() => starting.value || running.value !== null);
  const keyOf = (repoKey, screen) => `${repoKey ?? ''}|${screen}`;
  const thread = (repoKey, screen) => threads[keyOf(repoKey, screen)] ?? [];

  function ensureSubscribed() {
    if (!unsub) unsub = onHelpEvent(onEvent);
  }

  function onEvent(ev) {
    const run = running.value;
    if (!ev || !run || ev.requestId !== run.requestId) return;
    const t = run.turn;
    switch (ev.type) {
      case 'node':
        for (const s of t.steps) s.done = true;
        t.steps.push({ key: t.steps.length, step: ev.step, label: helpStepLabel(ev.step), done: false });
        break;
      case 'retry':
        t.attempt = ev.attempt ?? t.attempt + 1;
        t.text = '';
        break;
      case 'token':
        if ((ev.attempt ?? 1) > t.attempt) {
          t.attempt = ev.attempt;
          t.text = '';
        }
        t.text += ev.token ?? '';
        break;
      case 'done': {
        const r = ev.result ?? {};
        Object.assign(t, {
          status: 'done',
          text: typeof r.answer === 'string' ? r.answer : t.text,
          sources: Array.isArray(r.sources) ? [...r.sources] : [],
          sourceLabels: Array.isArray(r.sourceLabels) ? [...r.sourceLabels] : [],
          answered: r.answered !== false,
          unverified: r.unverified === true,
          guarded: r.guarded === true,
          guardLogId: Number.isSafeInteger(r.guardLogId) && r.guardLogId > 0 ? r.guardLogId : null,
        });
        running.value = null;
        break;
      }
      case 'cancelled':
        t.status = 'cancelled';
        running.value = null;
        break;
      case 'error':
        t.status = 'error';
        t.error = ev.error?.message ?? 'The help question could not be answered.';
        if (ev.error?.code === 'no-provider') noProvider.value = true;
        running.value = null;
        break;
      default:
        break;
    }
  }

  /**
   * FR-146: asks `question` about `screen`. `eyebrow` is the provider label at
   * the time of asking (the run uses the active provider).
   */
  async function ask({ repoKey = null, screen, question, descriptor = {}, eyebrow = '' }) {
    const text = typeof question === 'string' ? question.trim() : '';
    if (!text || busy.value || !screen) return false;
    ensureSubscribed();
    const key = keyOf(repoKey, screen);
    if (!threads[key]) threads[key] = [];
    threads[key].push(
      reactive({
        id: ++turnSeq, question: text, status: 'starting', text: '', steps: [], attempt: 1, eyebrow,
        sources: [], sourceLabels: [], answered: true, unverified: false, guarded: false, guardLogId: null,
        error: null, handoff: null,
      }),
    );
    const turn = threads[key][threads[key].length - 1];
    drafts[key] = '';
    starting.value = true;
    try {
      const res = await askHelp({ screen, question: text, descriptor: { ...descriptor } });
      if (res?.ok && res.handoff) {
        Object.assign(turn, { status: 'handoff', handoff: { question: res.handoff.question || text, message: res.handoff.message || '' } });
        return true;
      }
      if (!res?.ok) {
        if (res?.code === 'no-provider') {
          noProvider.value = true;
          threads[key].splice(threads[key].indexOf(turn), 1);
          return false;
        }
        Object.assign(turn, { status: 'error', error: res?.message ?? 'The help question could not be answered.' });
        return false;
      }
      turn.status = 'streaming';
      running.value = { requestId: res.requestId, turn };
      return true;
    } finally {
      starting.value = false;
    }
  }

  /** FR-146: Cancel. */
  async function cancel() {
    const run = running.value;
    if (!run) return false;
    return cancelHelp(run.requestId);
  }

  /** Releases the event subscription (store disposal, tests). */
  function close() {
    unsub?.();
    unsub = null;
  }

  return { threads, running, starting, busy, noProvider, drafts, keyOf, thread, ask, cancel, close, onEvent };
});
