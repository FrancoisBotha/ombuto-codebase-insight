// Help graph node 5: validate (FR-146; epic 21 §10, as Ask does). Reads the
// source markers in the answer and keeps only those that point at material the
// prompt carried: [help] (when the screen has help text), [glossary:<id>] (an
// entry for this screen), [assumption:<id>] (an assumption-register entry the
// prompt carried, XLAP-029) and [screen data] (when the screen had context). An
// answer with no valid marker gets exactly one retry: the answer (when it fits
// the budget) and a correction go back to the model and the graph returns to generate. An
// answer that says it can't answer from the material is valid without a
// marker. After the retry, an answer still citing nothing is returned marked
// unverified, with no sources.
import { buildRetryMessage } from './prompt.js';
import { estimatePromptTokens, PROMPT_FRAMING_TOKENS } from '../snippetBudget.js';
import { MAX_HELP_ATTEMPTS, emit, emitStep } from './context.js';

// HELP-013: gpt-oss on Ollama sometimes cites with its native fullwidth
// brackets (【screen data】); those count as the same markers.
const MARKER_RE = /[\[【]\s*(help|screen data|glossary:\s*([a-z][a-z0-9_]*)|assumption:\s*([a-z0-9][a-z0-9._/-]*[a-z0-9]))\s*[\]】]/gi;
const CANNOT_RE = /\b(?:can(?:'|’)?t|cannot|can not|unable to)\s+answer\b/i;

/**
 * The valid sources an answer cites, in first-use order: 'help', 'glossary:<id>', 'assumption:<id>', 'screen data'.
 * @param {string} text
 * @param {{help: boolean, screenData: boolean, glossaryIds: Set<string>, assumptionIds?: Set<string>}} valid
 */
export function parseSources(text, valid) {
  const out = [];
  // Register ids keep their case (antipatterns.gate.warning.minPrecision); markers match them case-insensitively.
  const assumptionIds = new Map([...(valid.assumptionIds ?? [])].map((id) => [id.toLowerCase(), id]));
  for (const m of String(text ?? '').matchAll(MARKER_RE)) {
    const kind = m[1].toLowerCase();
    let source = null;
    if (kind === 'help' && valid.help) source = 'help';
    else if (kind === 'screen data' && valid.screenData) source = 'screen data';
    else if (m[2] && valid.glossaryIds.has(m[2].toLowerCase())) source = `glossary:${m[2].toLowerCase()}`;
    else if (m[3] && assumptionIds.has(m[3].toLowerCase())) source = `assumption:${assumptionIds.get(m[3].toLowerCase())}`;
    if (source && !out.includes(source)) out.push(source);
  }
  return out;
}

/** The answer with its markers taken out, for display. */
export function stripMarkers(text) {
  return String(text ?? '')
    .replace(MARKER_RE, '')
    .replace(/[ \t]+([.,;:!?)])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/[ \t]+$/gm, '')
    .trim();
}

/** What each source is called in the answer's footer (epic 21 §6). */
export function sourceLabel(source, glossary = [], assumptions = []) {
  if (source === 'help') return "this screen's help";
  if (source === 'screen data') return 'screen data';
  if (source.startsWith('assumption:')) {
    const id = source.slice('assumption:'.length);
    return `assumption register: ${assumptions.find((e) => e.id === id)?.id ?? id}`;
  }
  const id = source.slice('glossary:'.length);
  const entry = glossary.find((m) => m.id === id);
  return `glossary: ${entry?.name ?? id}`;
}

/** Where validate goes next: back to generate for the one retry, else the end. */
export function afterValidate(state) {
  return state.retryReason ? 'generate' : 'end';
}

/**
 * The retry prompt (HELP-013). The builder reserved the correction in the
 * budget. The ungrounded answer goes back too when it still fits the token
 * budget, so the model can add markers to its own answer (a small model given
 * only the correction treats it as a new question and gives up). A reply too
 * large for the budget is left out rather than overflowing the context.
 */
export function retryMessages(messages, reply, tokenBudget) {
  const correction = { role: 'user', content: buildRetryMessage() };
  const withReply = [...messages, { role: 'assistant', content: reply }, correction];
  const fits = !Number.isFinite(tokenBudget) || estimatePromptTokens(withReply) + PROMPT_FRAMING_TOKENS <= tokenBudget;
  return fits ? withReply : [...messages, correction];
}

export async function validateNode(state, config) {
  const attempt = state.attempt ?? 1;
  if (attempt === 1) emitStep(config, 'validate', state);
  const reply = state.reply ?? '';
  const valid = {
    help: Boolean(state.helpText),
    screenData: Boolean(state.screenData),
    glossaryIds: new Set((state.glossary ?? []).map((m) => m.id)),
    assumptionIds: new Set((state.assumptions ?? []).map((e) => e.id)),
  };
  const sources = parseSources(reply, valid);
  const cannotAnswer = sources.length === 0 && CANNOT_RE.test(reply);
  const done = (extra) => ({
    retryReason: null,
    answer: stripMarkers(reply),
    sources,
    sourceLabels: sources.map((s) => sourceLabel(s, state.glossary, state.assumptions)),
    answered: !cannotAnswer,
    unverified: false,
    ...extra,
  });

  if (sources.length > 0 || cannotAnswer) return done();
  if (attempt < MAX_HELP_ATTEMPTS) {
    const reason = 'The answer had no source marker.';
    emit(config, { type: 'retry', attempt: attempt + 1, reason });
    return {
      attempt: attempt + 1,
      retryReason: reason,
      messages: retryMessages(state.messages, reply, state.tokenBudget),
    };
  }
  return done({ unverified: true });
}
