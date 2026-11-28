// XLAP-029 (epic 41 §3.7a, FR-219): Ask about this screen (the help chatbot)
// can cite assumption-register entries when asked why something was or was
// not flagged or scored. loadHelp adds the most relevant register entries for
// such a question as "### Source [assumption:<id>]" blocks; validate accepts
// [assumption:<id>] markers for them; the budget drops them (least relevant
// first) before refusing a request.
import { describe, it, expect } from 'vitest';
import { runHelp, parseSources, stripMarkers } from '../../../../src/main/ai/helpGraph.js';
import { loadHelpNode } from '../../../../src/main/ai/helpNodes/loadHelp.js';
import { buildHelpMessages } from '../../../../src/main/ai/helpNodes/prompt.js';
import { buildBudgetedHelpMessages, HELP_TRIM_ORDER } from '../../../../src/main/ai/helpNodes/budget.js';
import { sourceLabel } from '../../../../src/main/ai/helpNodes/validate.js';
import { SOURCE_MARKERS } from '../../../../src/main/ai/prompts/promptFormat.js';
import { getAssumption } from '../../../../src/shared/help/assumptionsHelp.js';
import { fakeProvider } from './helpFakeProvider.js';

const DEAD_Q = "Why wasn't this file counted as dead code?";

describe('help chatbot cites the assumption register (AC4)', () => {
  it('loads the relevant register entries for a why-not-scored question, and none for other questions', async () => {
    const config = { configurable: { help: {} } };
    const out = await loadHelpNode({ screen: 'quality', question: DEAD_Q }, config);
    expect(out.assumptions.map((e) => e.id)).toContain('quality.dead_code');
    const other = await loadHelpNode({ screen: 'quality', question: 'Which tab shows TODOs?' }, config);
    expect(other.assumptions).toEqual([]);
  });

  it('puts each entry in the prompt as a citable source block', () => {
    const entry = getAssumption('quality.dead_code');
    const [system] = buildHelpMessages({ title: 'Code Quality', question: DEAD_Q, helpText: '## What this screen shows\nX.', assumptions: [entry] });
    expect(SOURCE_MARKERS.assumption('quality.dead_code')).toBe('[assumption:quality.dead_code]');
    expect(system.content).toContain('### Source [assumption:quality.dead_code]');
    expect(system.content).toContain(entry.statement);
    expect(system.content).toContain(entry.why);
    expect(system.content).toContain('[assumption:<id>]');
  });

  it('sends exactly the old prompt when no entry applies', () => {
    const input = { title: 'Overview', question: 'Which is lowest?', helpText: '## What this screen shows\nScores.', screenData: 'Quality: 35/100' };
    expect(buildHelpMessages({ ...input, assumptions: [] })).toEqual(buildHelpMessages(input));
  });

  it('accepts [assumption:<id>] markers only for entries the prompt carried', () => {
    const valid = { help: true, screenData: false, glossaryIds: new Set(), assumptionIds: new Set(['quality.dead_code', 'antipatterns.excuse.error-handling/swallowed-exception.optional-binding']) };
    const text =
      'Possible dynamic use is not counted [assumption:quality.dead_code]. A catch without a variable is deliberate [assumption:antipatterns.excuse.error-handling/swallowed-exception.optional-binding]. Made up [assumption:quality.nope].';
    expect(parseSources(text, valid)).toEqual(['assumption:quality.dead_code', 'assumption:antipatterns.excuse.error-handling/swallowed-exception.optional-binding']);
    expect(stripMarkers(text)).not.toMatch(/assumption:/);
    expect(sourceLabel('assumption:quality.dead_code', [], [getAssumption('quality.dead_code')])).toBe('assumption register: quality.dead_code');
  });

  it('answers a why-not question citing the register end to end', async () => {
    const provider = fakeProvider(['Code used only by tests is listed but not counted [assumption:quality.dead_code].']);
    const out = await runHelp({ screen: 'quality', question: DEAD_Q, getProvider: () => provider, getScreenContext: () => ({ text: 'Dead code: 3' }) });
    expect(out.status).toBe('done');
    expect(out.sources).toEqual(['assumption:quality.dead_code']);
    expect(out.sourceLabels).toEqual(['assumption register: quality.dead_code']);
    expect(out.unverified).toBe(false);
    expect(provider.calls[0].messages[0].content).toContain('### Source [assumption:quality.dead_code]');
  });

  it('drops register entries, least relevant first, before refusing a small budget', () => {
    const entries = ['quality.dead_code', 'quality.source-files', 'quality.not-analysed-parts'].map(getAssumption);
    const input = { title: 'Code Quality', question: DEAD_Q, helpText: '## What this screen shows\nX.', screenData: 'Dead code: 3', assumptions: entries };
    expect(HELP_TRIM_ORDER.at(-1)).toBe('assumption register entries');
    const full = buildBudgetedHelpMessages(input, 100_000);
    expect(full.cuts).toEqual([]);
    expect(full.assumptions).toHaveLength(3);
    // ~906 tokens with all three entries, ~695 with the first only.
    const tight = buildBudgetedHelpMessages(input, 760);
    expect(tight.cuts).toEqual(['assumption register entries']);
    expect(tight.assumptions.map((e) => e.id)).toEqual(['quality.dead_code']);
    expect(tight.messages[0].content).toContain('[assumption:quality.dead_code]');
    expect(tight.messages[0].content).not.toContain('[assumption:quality.source-files]');
    // Without any entry the material may still not fit: then the request is refused, as before.
    expect(() => buildBudgetedHelpMessages(input, 300)).toThrow(/context/i);
  });
});
