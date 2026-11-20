// Test helper (not a test) for HELP-008: a fake provider implementing the
// provider interface. Each generate() call streams the next scripted reply
// word by word; with `slow` it streams until the signal aborts.
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';

export const GOOD_HELP_ANSWER =
  'It is first because it has the highest churn × complexity [screen data]. Churn × complexity multiplies the two [glossary:churn_x_complexity].';

export function fakeProvider(replies = [GOOD_HELP_ANSWER], { provider = 'embedded', model = 'qwen-3b', remote = false, slow = false } = {}) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider, model, badge: 'Local · Embedded', ...(remote ? { remote: true } : {}) }),
    generate({ messages, signal }) {
      calls.push({ messages: structuredClone(messages) });
      const reply = replies[Math.min(calls.length - 1, replies.length - 1)];
      return createGenerationStream(async (push) => {
        if (slow) {
          while (!signal?.aborted) {
            push('word ');
            await new Promise((r) => setTimeout(r, 20));
          }
          return { provider, model, text: '', cancelled: true };
        }
        if (reply instanceof Error) throw reply;
        for (const w of reply.split(/(?<= )/)) push(w);
        return { provider, model, text: reply, cancelled: signal?.aborted === true };
      });
    },
  };
}
