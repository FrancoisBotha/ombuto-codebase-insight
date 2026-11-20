// Help graph node 5: validate (FR-146; epic 21 §10, as Ask does). Reads the
// source markers in the answer and keeps only those that point at material the
// prompt carried: [help] (when the screen has help text), [glossary:<id>] (an
// entry for this screen) and [screen data] (when the screen had context). An
// answer with no valid marker gets exactly one retry: the answer and a
// correction go back to the model and the graph returns to generate. An
// answer that says it can't answer from the material is valid without a
// marker. After the retry, an answer still citing nothing is returned marked
// unverified, with no sources.
import { buildRetryMessage } from './prompt.js';
import { MAX_HELP_ATTEMPTS, emit, emitStep } from './context.js';

const MARKER_RE = /\[\s*(help|screen data|glossary:\s*([a-z][a-z0-9_]*))\s*\]/gi;
const CANNOT_RE = /\b(?:can(?:'|’)?t|cannot|can not|unable to)\s+answer\b/i;

/**
 * The valid sources an answer cites, in first-use order: 'help', 'glossary:<id>', 'screen data'.
 * @param {string} text
 * @param {{help: boolean, screenData: boolean, glossaryIds: Set<string>}} valid
 */
export function parseSources(text, valid) {
  const out = [];
  for (const m of String(text ?? '').matchAll(MARKER_RE)) {
    const kind = m[1].toLowerCase();
    let source = null;
    if (kind === 'help' && valid.help) source = 'help';
    else if (kind === 'screen data' && valid.screenData) source = 'screen data';
    else if (m[2] && valid.glossaryIds.has(m[2].toLowerCase())) source = `glossary:${m[2].toLowerCase()}`;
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
export function sourceLabel(source, glossary = []) {
  if (source === 'help') return "this screen's help";
  if (source === 'screen data') return 'screen data';
  const id = source.slice('glossary:'.length);
  const entry = glossary.find((m) => m.id === id);
  return `glossary: ${entry?.name ?? id}`;
}

/** Where validate goes next: back to generate for the one retry, else the end. */
export function afterValidate(state) {
  return state.retryReason ? 'generate' : 'end';
}

export async function validateNode(state, config) {
  const attempt = state.attempt ?? 1;
  if (attempt === 1) emitStep(config, 'validate', state);
  const reply = state.reply ?? '';
  const valid = {
    help: Boolean(state.helpText),
    screenData: Boolean(state.screenData),
    glossaryIds: new Set((state.glossary ?? []).map((m) => m.id)),
  };
  const sources = parseSources(reply, valid);
  const cannotAnswer = sources.length === 0 && CANNOT_RE.test(reply);
  const done = (extra) => ({
    retryReason: null,
    answer: stripMarkers(reply),
    sources,
    sourceLabels: sources.map((s) => sourceLabel(s, state.glossary)),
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
      messages: [...state.messages, { role: 'assistant', content: reply }, { role: 'user', content: buildRetryMessage() }],
    };
  }
  return done({ unverified: true });
}
