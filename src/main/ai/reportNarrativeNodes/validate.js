// Narrative graph node 4: validate (FR-154). The narrative may only name
// files and numbers the report data carries: every path-like token (one with a
// slash, or a name with a code / config file extension) must appear in the
// serialised data, and every number must be one of the data's numbers (or a
// rounding of one, or a share as a percentage). Out of 100 and the like are
// allowed. A rejected narrative gets exactly one retry: the reply and a
// correction naming what was wrong go back to the model and the graph returns
// to generate. A narrative still rejected after the retry fails the run with
// narrative_invalid; nothing is stored.
import { buildRetryMessage } from './prompt.js';
import { MAX_NARRATIVE_ATTEMPTS, NarrativeError, emit, emitStep } from './context.js';

const EXTENSIONS =
  'js|mjs|cjs|jsx|ts|tsx|mts|cts|vue|svelte|py|rb|go|rs|java|kt|kts|scala|swift|cs|fs|php|c|h|cc|cpp|hpp|m|mm|sh|ps1|sql|' +
  'json|ya?ml|toml|ini|cfg|conf|env|lock|xml|html?|css|scss|less|md|txt|gradle|csproj|sln|dockerfile';
const SLASH_RE = /(?<![\w@./-])[\w@.-]+(?:\/[\w@.-]+)+/g;
const EXT_RE = new RegExp(`(?<![\\w@./-])[\\w@-][\\w@.-]*\\.(?:${EXTENSIONS})(?![\\w/])`, 'gi');
const NUMBER_RE = /(?<![\w.])\d+(?:[.,]\d+)*(?!\w)/g;
/** Slash words that are not paths. */
const NOT_PATHS = new Set(['and/or', 'either/or', 'n/a', 'w/o', 'i/o', 'read/write', 'input/output', 'yes/no', 'on/off', 'true/false', 'client/server']);
/** Numbers any narrative may use: none, one, and the score scale. */
const ALWAYS_NUMBERS = ['0', '1', '100'];

const trimTail = (token) => token.replace(/[.]+$/, '');

/** A number token in one form: thousands commas dropped, a plain decimal without trailing zeros. */
function canonicalNumber(token) {
  let t = token;
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(t)) t = t.replace(/,/g, '');
  if (/^\d+(?:\.\d+)?$/.test(t)) return String(Number(t));
  return t;
}

function addDerived(set, value) {
  if (!Number.isFinite(value)) return;
  const v = Math.abs(value);
  set.add(canonicalNumber(String(v)));
  if (!Number.isInteger(v)) {
    set.add(String(Math.round(v)));
    set.add(String(Math.floor(v)));
    set.add(canonicalNumber(v.toFixed(1)));
    set.add(canonicalNumber(v.toFixed(2)));
  }
  if (v > 0 && v < 1) {
    const pct = v * 100;
    set.add(String(Math.round(pct)));
    set.add(String(Math.floor(pct)));
    set.add(canonicalNumber(pct.toFixed(1)));
  }
}

function walkNumbers(value, set) {
  if (typeof value === 'number') addDerived(set, value);
  else if (Array.isArray(value)) for (const v of value) walkNumbers(v, set);
  else if (value !== null && typeof value === 'object') for (const v of Object.values(value)) walkNumbers(v, set);
}

/** The numbers the data allows. */
function allowedNumbers(data, json) {
  const set = new Set(ALWAYS_NUMBERS);
  for (const m of json.matchAll(NUMBER_RE)) set.add(canonicalNumber(m[0]));
  walkNumbers(data, set);
  return set;
}

/** Path-like tokens in the text, in first-use order. */
function pathTokens(text) {
  const out = [];
  const add = (t) => {
    const token = trimTail(t);
    if (token === '' || out.includes(token)) return;
    if (NOT_PATHS.has(token.toLowerCase())) return;
    if (/^[\d./]+$/.test(token)) return; // 72/100, 1/3: numbers, checked as numbers
    out.push(token);
  };
  for (const m of text.matchAll(SLASH_RE)) add(m[0]);
  const withSlash = out.slice();
  for (const m of text.matchAll(EXT_RE)) {
    const token = trimTail(m[0]);
    if (!withSlash.some((p) => p.includes(token))) add(token);
  }
  return out;
}

/**
 * Checks a narrative against the report data it was written from.
 *
 * @param {string} text
 * @param {object} data  promptModel(model)
 * @returns {{ok: boolean, unknownFiles: string[], unknownNumbers: string[]}}
 */
export function checkNarrative(text, data) {
  const reply = String(text ?? '');
  const json = JSON.stringify(data ?? {});
  const unknownFiles = pathTokens(reply).filter((p) => !json.includes(p));
  const numbers = allowedNumbers(data ?? {}, json);
  const unknownNumbers = [];
  for (const m of reply.matchAll(NUMBER_RE)) {
    const n = canonicalNumber(m[0]);
    if (!numbers.has(n) && !unknownNumbers.includes(m[0])) unknownNumbers.push(m[0]);
  }
  return { ok: unknownFiles.length === 0 && unknownNumbers.length === 0, unknownFiles, unknownNumbers };
}

/** The narrative as stored: plain text on one paragraph, without surrounding quotes. */
export function cleanNarrative(text) {
  return String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["“](.*)["”]$/, '$1')
    .trim();
}

/** Where validate goes next: back to generate for the one retry, else store. */
export function afterValidate(state) {
  return state.retryReason ? 'generate' : 'store';
}

export async function validateNode(state, config) {
  const attempt = state.attempt ?? 1;
  if (attempt === 1) emitStep(config, 'validate', state);
  const text = cleanNarrative(state.reply);
  const empty = text === '';
  const check = empty ? { ok: false, unknownFiles: [], unknownNumbers: [] } : checkNarrative(text, state.data);
  if (check.ok) return { retryReason: null, text };

  const reason = empty
    ? 'The narrative was empty.'
    : 'The narrative named files or numbers that are not in the report.';
  if (attempt < MAX_NARRATIVE_ATTEMPTS) {
    emit(config, { type: 'retry', attempt: attempt + 1, reason });
    return {
      attempt: attempt + 1,
      retryReason: reason,
      messages: [...state.messages, { role: 'assistant', content: state.reply ?? '' }, { role: 'user', content: buildRetryMessage({ ...check, empty }) }],
    };
  }
  throw new NarrativeError(`${reason} Try Regenerate, or choose another model.`, 'narrative_invalid');
}
