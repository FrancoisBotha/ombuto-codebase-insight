// HELP-013: budget material before composing the registry prompt. Never slice
// composed messages: registry rules/overrides, source headings and screen data
// must survive byte-for-byte. Counts use the same estimate as Ask (ASK-011).
import { buildHelpMessages, buildRetryMessage } from './prompt.js';
import { ANSWER_RESERVE_TOKENS, CONTEXT_ESTIMATE_SAFETY, FALLBACK_CONTEXT_SIZE,
  PROMPT_FRAMING_TOKENS, estimatePromptTokens } from '../snippetBudget.js';
import { OLLAMA_CONTEXT_SIZE } from '../providers/ollamaProvider.js';
import { HelpError } from './context.js';

// Fixed conservative context assumption for remote APIs and CLI providers,
// which do not expose budgetInfo. This is a cap, not a model-context claim.
export const FIXED_HELP_CONTEXT_SIZE = 8192;

// Exhaust each class in this order; stop as soon as the complete request fits.
//   1. glossary long text (and formula), keeping name and short text;
//   2. glossary entries named in neither the question nor the screen data;
//   3. earlier chat turns, oldest first;
//   4. help sections other than "What this screen shows" / "How to read it";
//   5. glossary entries named only in the screen data (HELP-013 retry
//      decision): the screen data still carries their names and values, and
//      entries named in the question are kept. Without this step the real
//      Overview material (15 entries named by its screen data) cannot fit a
//      2,048-token input allowance.
//   6. assumption-register entries (XLAP-029), least relevant first: they
//      are only there for a "why was this flagged / scored" question, so
//      they go last.
// Never cut: screen data (already capped by NFR-042), the two core help
// sections, entries named in the question and every registry rule/marker line.
export const HELP_TRIM_ORDER = Object.freeze(['glossary long text', 'unmentioned glossary entries', 'history', 'help sections',
  'glossary entries named only in the screen data', 'assumption register entries']);

export async function helpPromptBudget(provider) {
  let contextSize;
  if (typeof provider?.budgetInfo === 'function') {
    try { contextSize = (await provider.budgetInfo())?.contextSize; } catch { /* generation reports load failures */ }
    if (!Number.isFinite(contextSize) || contextSize <= 0) contextSize = FALLBACK_CONTEXT_SIZE;
  } else {
    // A guarded remote Ollama wrapper uses the same num_ctx as local Ollama.
    contextSize = provider?.describe?.()?.provider === 'ollama' ? OLLAMA_CONTEXT_SIZE : FIXED_HELP_CONTEXT_SIZE;
  }
  return Math.max(0, Math.floor((contextSize - ANSWER_RESERVE_TOKENS) * CONTEXT_ESTIMATE_SAFETY));
}

function named(entry, text) {
  const normalized = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
  return [entry.name, entry.id].some(value => {
    const name = String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return name && normalized.includes(` ${name} `);
  });
}

/** tokenBudget is the input allowance AFTER reserving the answer and safety. */
export function buildBudgetedHelpMessages(input, tokenBudget) {
  const material = { ...input, glossary: [...(input.glossary ?? [])], assumptions: [...(input.assumptions ?? [])], history: [...(input.history ?? [])] };
  const cuts = [];
  const retry = { role: 'user', content: buildRetryMessage() };
  const mark = (source) => { if (!cuts.includes(source)) cuts.push(source); };
  const compose = () => {
    const messages = buildHelpMessages(material);
    if (cuts.length) messages[0].content += `\n\nShortened sources: ${cuts.join(', ')}.`;
    return messages;
  };
  // Reserve the correction even on attempt 1. Retry sends only that correction,
  // not the ungrounded answer (which could consume the whole answer reserve).
  const fits = () => estimatePromptTokens([...compose(), retry]) + PROMPT_FRAMING_TOKENS <= tokenBudget;
  const result = () => ({ messages: compose(), cuts, glossary: material.glossary, assumptions: material.assumptions, helpText: material.helpText });
  if (fits()) return result();

  for (let i = 0; i < material.glossary.length; i++) {
    const entry = material.glossary[i];
    if (!entry.long && !entry.formula) continue;
    material.glossary[i] = { ...entry, long: '', formula: '' };
    mark(HELP_TRIM_ORDER[0]);
    if (fits()) return result();
  }
  const mentionedIn = `${input.question}\n${input.screenData ?? ''}`;
  for (const entry of [...material.glossary]) {
    if (named(entry, mentionedIn)) continue;
    material.glossary = material.glossary.filter(m => m !== entry);
    mark(HELP_TRIM_ORDER[1]);
    if (fits()) return result();
  }
  while (material.history.length) {
    material.history.shift();
    mark(HELP_TRIM_ORDER[2]);
    if (fits()) return result();
  }
  // Only level-two sections delimit the bundled help. Keep the title/preamble
  // and core sections verbatim, including any level-three headings inside them.
  const sections = String(material.helpText ?? '').split(/(?=^## )/m);
  for (let i = sections.length - 1; i >= 0; i--) {
    if (!/^## /m.test(sections[i]) || /^## (What this screen shows|How to read it)\s*$/m.test(sections[i])) continue;
    sections.splice(i, 1);
    material.helpText = sections.join('');
    mark(HELP_TRIM_ORDER[3]);
    if (fits()) return result();
  }
  for (const entry of [...material.glossary]) {
    if (named(entry, input.question ?? '')) continue;
    material.glossary = material.glossary.filter(m => m !== entry);
    mark(HELP_TRIM_ORDER[4]);
    if (fits()) return result();
  }
  // Best first (assumptionsForQuestion), so drop from the end.
  while (material.assumptions.length) {
    material.assumptions.pop();
    mark(HELP_TRIM_ORDER[5]);
    if (fits()) return result();
  }
  throw new HelpError('The provider context is too small for this screen data and the required help rules. Choose a model with a larger context in Settings.', 'help_context_too_small');
}
