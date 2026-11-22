import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildBudgetedHelpMessages, helpPromptBudget, HELP_TRIM_ORDER } from '../../../../src/main/ai/helpNodes/budget.js';
import { buildHelpMessages, buildRetryMessage, CANNOT_ANSWER } from '../../../../src/main/ai/helpNodes/prompt.js';
import { estimatePromptTokens, ANSWER_RESERVE_TOKENS, CONTEXT_ESTIMATE_SAFETY, PROMPT_FRAMING_TOKENS } from '../../../../src/main/ai/snippetBudget.js';
import { metricsForScreen } from '../../../../src/shared/help/glossary.js';
import { runHelp, parseSources, stripMarkers } from '../../../../src/main/ai/helpGraph.js';
import { fakeProvider } from './helpFakeProvider.js';
import { setPromptOverrideSource } from '../../../../src/main/ai/prompts/promptRegistry.js';

// Normalise line endings: a Windows checkout with core.autocrlf=true turns the
// fixture's LF into CRLF, which would change its length (3,394 chars is the LF
// screen context the renderer sends) and the token estimate.
const readLf = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const overview = {
  title: 'Overview', question: 'Which sub-score is the lowest?',
  helpText: readLf('../../../../src/shared/help/screens/overview.md'),
  glossary: metricsForScreen('overview'),
  screenData: readLf('../../../fixtures/help/overview-context.txt'),
};
const small = { title: 'Overview', question: 'Which is lowest?', helpText: '## What this screen shows\nScores.', screenData: 'Quality: 35/100' };

describe('help prompt budget (HELP-013)', () => {
  it.each([2611, 4096])('keeps real Overview screen data and rules within a %i-token input budget, including retry', (tokenBudget) => {
    expect(overview.glossary).toHaveLength(20);
    expect(overview.screenData).toHaveLength(3394);
    const out = buildBudgetedHelpMessages(overview, tokenBudget);
    expect(estimatePromptTokens([...out.messages, { role: 'user', content: buildRetryMessage() }])).toBeLessThanOrEqual(tokenBudget);
    expect(out.messages[0].content).toContain(overview.screenData);
    expect(out.messages[0].content).toContain(CANNOT_ANSWER);
    expect(out.messages[0].content).toContain('### Source [screen data]');
    expect(out.messages[0].content).toContain('Every answer must have at least one marker.');
    expect(out.messages[0].content).toContain('Shortened sources:');
    expect(out.cuts[0]).toBe(HELP_TRIM_ORDER[0]);
  });

  it('leaves fitting messages byte-for-byte unchanged', () => {
    const out = buildBudgetedHelpMessages(small, 4096);
    expect(out.messages).toEqual(buildHelpMessages(small));
    expect(out.cuts).toEqual([]);
  });

  it('preserves registry overrides and locked rules when trimming material', () => {
    setPromptOverrideSource(() => ({ 'help.system': { style: { text: 'Explain the result plainly.' } } }));
    try {
      const out = buildBudgetedHelpMessages(overview, 2611);
      const original = buildHelpMessages(overview)[0].content;
      expect(out.messages[0].content).toContain('Explain the result plainly.');
      expect(out.messages[0].content.split('### Source [help]')[0]).toBe(original.split('### Source [help]')[0]);
    } finally { setPromptOverrideSource(null); }
  });

  it('stops after long text when it fits, retaining names, short text, history and help', () => {
    const input = { ...small, glossary: [{ id: 'quality', name: 'Quality', short: 'Short definition.', long: 'long '.repeat(2000) }],
      history: [{ question: 'Previous', answer: 'Previous answer' }] };
    const out = buildBudgetedHelpMessages(input, 600);
    expect(out.cuts).toEqual(['glossary long text']);
    expect(out.messages[0].content).toContain('Quality: Short definition.');
    expect(out.messages[0].content).toContain(small.helpText);
    expect(out.messages[1].content).toBe('Previous');
  });

  it('cuts long glossary text, unmentioned entries, oldest history, then optional help', () => {
    const input = { ...small, question: 'Quality?',
      glossary: [{ id: 'quality', name: 'Quality', short: 'Keep this definition.', long: 'long '.repeat(500) },
        { id: 'unused', name: 'Unused', short: 'extra '.repeat(500), long: 'long '.repeat(500) }],
      history: [{ question: 'Oldest', answer: 'old '.repeat(500) }, { question: 'Newest', answer: 'new '.repeat(500) }],
      helpText: small.helpText + '\n## How to read it\nLower is worse.\n## Common questions\n' + 'optional '.repeat(500),
    };
    const out = buildBudgetedHelpMessages(input, 700);
    expect(out.cuts).toEqual(HELP_TRIM_ORDER.slice(0, 4));
    expect(out.messages[0].content).toContain('Keep this definition.');
    expect(out.messages[0].content).toContain('Lower is worse.');
    expect(out.messages[0].content).not.toContain('[glossary:unused]');
    expect(out.messages).toHaveLength(2);
    expect(input.glossary[0].long).toContain('long');
  });

  it('drops history oldest first and stops when it fits', () => {
    const input = { ...small, history: [{ question: 'Oldest', answer: 'old '.repeat(500) }, { question: 'Newest', answer: 'recent' }] };
    const out = buildBudgetedHelpMessages(input, 500);
    expect(out.messages.map(m => m.content)).toContain('Newest');
    expect(out.messages.map(m => m.content)).not.toContain('Oldest');
    expect(out.cuts).toEqual(['history']);
  });

  it.each(['embedded', 'ollama'])('reads %s budgetInfo before sending and budgets the retry', async (id) => {
    const provider = fakeProvider(['No marker '.repeat(1000), 'Quality is lowest [screen data].'], { provider: id });
    provider.budgetInfo = vi.fn(async () => {
      expect(provider.calls).toHaveLength(0);
      return { contextSize: 4096 };
    });
    const out = await runHelp({ screen: 'overview', question: overview.question, getProvider: () => provider,
      getScreenContext: () => ({ text: overview.screenData }) });
    expect(out.status).toBe('done');
    expect(provider.budgetInfo).toHaveBeenCalledOnce();
    expect(provider.calls).toHaveLength(2);
    for (const call of provider.calls) {
      expect(estimatePromptTokens(call.messages)).toBeLessThanOrEqual(Math.floor((4096 - ANSWER_RESERVE_TOKENS) * CONTEXT_ESTIMATE_SAFETY));
      expect(call.messages[0].content).toContain(overview.screenData);
    }
    // The ~1,000-token ungrounded reply does not fit next to the prompt, so the
    // retry carries only the correction.
    expect(provider.calls[1].messages.some(m => m.role === 'assistant')).toBe(false);
  });

  it('resends a short ungrounded reply with the retry when it fits the budget', async () => {
    // A small model needs its own first answer to add markers to; without it
    // the bare correction reads as a new question and it gives up.
    const first = 'The lowest sub-score is Quality at 35/100.';
    const provider = fakeProvider([first, 'The lowest is Quality at 35/100 [screen data].']);
    provider.budgetInfo = async () => ({ contextSize: 4096 });
    const out = await runHelp({ screen: 'overview', question: overview.question, getProvider: () => provider,
      getScreenContext: () => ({ text: overview.screenData }) });
    expect(out.sources).toEqual(['screen data']);
    const retry = provider.calls[1].messages;
    expect(retry.at(-2)).toEqual({ role: 'assistant', content: first });
    expect(retry.at(-1)).toEqual({ role: 'user', content: buildRetryMessage() });
    expect(estimatePromptTokens(retry) + PROMPT_FRAMING_TOKENS).toBeLessThanOrEqual(2611);
  });

  it('accepts the fullwidth 【screen data】 citation gpt-oss writes on Ollama', () => {
    const valid = { help: true, screenData: true, glossaryIds: new Set(['churn']) };
    expect(parseSources('Quality (35/100)【screen data】 and 【glossary:churn】', valid)).toEqual(['screen data', 'glossary:churn']);
    expect(stripMarkers('Quality (35/100)【screen data】.')).toBe('Quality (35/100).');
  });

  it('reserves answer tokens and safety for reported, fallback and fixed budgets', async () => {
    expect(await helpPromptBudget({ budgetInfo: async () => ({ contextSize: 4096 }) })).toBe(2611);
    expect(await helpPromptBudget({ budgetInfo: async () => { throw new Error('load'); } })).toBe(870);
    expect(await helpPromptBudget({ describe: () => ({ provider: 'openrouter' }) })).toBe(Math.floor((8192 - 1024) * 0.85));
    expect(await helpPromptBudget({ describe: () => ({ provider: 'claude-code' }) })).toBe(Math.floor((8192 - 1024) * 0.85));
  });

  it('fits real Overview into a 2,048-token input budget by also dropping entries named only in the screen data', () => {
    const out = buildBudgetedHelpMessages(overview, 2048);
    expect(estimatePromptTokens([...out.messages, { role: 'user', content: buildRetryMessage() }]) + PROMPT_FRAMING_TOKENS).toBeLessThanOrEqual(2048);
    const system = out.messages[0].content;
    expect(system).toContain(overview.screenData);
    expect(system).toContain(CANNOT_ANSWER);
    expect(system).toContain('### Source [screen data]');
    expect(system).toContain('Every answer must have at least one marker.');
    expect(system).toContain('## What this screen shows');
    expect(system).toContain('## How to read it');
    expect(system).not.toContain('## What to do next');
    // Cuts follow HELP_TRIM_ORDER (no history here, so that step marks nothing)
    // and the last step taken is the fifth.
    const order = out.cuts.map(c => HELP_TRIM_ORDER.indexOf(c));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).not.toContain(-1);
    expect(out.cuts.at(-1)).toBe(HELP_TRIM_ORDER[4]);
    expect(system).toContain(`Shortened sources: ${out.cuts.join(', ')}.`);
  });

  it('keeps glossary entries named in the question under the fifth cut', () => {
    const out = buildBudgetedHelpMessages({ ...overview, question: 'Why is Quality the lowest?' }, 2048);
    expect(out.glossary.map(e => e.id)).toContain('subscore_quality');
    expect(out.messages[0].content).toContain('[glossary:subscore_quality]');
  });

  it('refuses a 2,048-token total context (870 input tokens) instead of cutting protected material', () => {
    // Rules (~174) plus the 3,394-char screen data (~849) alone exceed 870.
    expect(() => buildBudgetedHelpMessages(overview, 870)).toThrow(/context/i);
  });
});
