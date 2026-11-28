// Commit message trailers, epic 46 (FR-226, AUTHID-006). Pure functions: the
// caller passes raw_commit.body (the message after the subject line).
//
// The trailer block is the last paragraph of the body (paragraphs are
// separated by blank lines) when every line of it is a trailer
// ("Key: value", the key made of letters, digits and hyphens) or a
// continuation line (starts with whitespace) and the first line is a trailer.
// Trailers anywhere else in the message, such as one quoted from another
// commit, are ignored. Keys compare case-insensitively.
//
// A Co-authored-by value must be "Name <email>" with a non-empty name;
// anything else is skipped as malformed.
import { classifyAuthorKind, AUTHOR_KINDS } from './authorIdentity.js';

const TRAILER_LINE = /^([A-Za-z0-9][A-Za-z0-9-]*)\s*:(.*)$/;
const CONTINUATION = /^[ \t]/;
const NAME_EMAIL = /^([^<>]*?)\s*<([^<>\s]+)>$/;

/**
 * The trailers of the body's trailer block, in order. Continuation lines are
 * joined to their trailer's value with a space.
 *
 * @param {string|null|undefined} body
 * @returns {Array<{key: string, value: string}>}
 */
export function parseTrailers(body) {
  if (typeof body !== 'string') return [];
  const lines = body.replace(/\r\n?/g, '\n').replace(/\s+$/, '').split('\n');
  let start = lines.length;
  while (start > 0 && lines[start - 1].trim() !== '') start--;
  const block = lines.slice(start);
  if (block.length === 0 || !TRAILER_LINE.test(block[0])) return [];
  const trailers = [];
  for (const line of block) {
    const m = TRAILER_LINE.exec(line);
    if (m) trailers.push({ key: m[1], value: m[2].trim() });
    else if (CONTINUATION.test(line)) trailers[trailers.length - 1].value += ` ${line.trim()}`;
    else return []; // prose in the last paragraph: not a trailer block
  }
  return trailers;
}

/**
 * The well-formed Co-authored-by trailers of a commit body.
 *
 * @param {string|null|undefined} body
 * @returns {Array<{name: string, email: string}>}
 */
export function parseCoAuthors(body) {
  const coAuthors = [];
  for (const { key, value } of parseTrailers(body)) {
    if (key.toLowerCase() !== 'co-authored-by') continue;
    const m = NAME_EMAIL.exec(value.trim());
    if (!m || m[1].trim() === '') continue;
    coAuthors.push({ name: m[1].trim(), email: m[2] });
  }
  return coAuthors;
}

/**
 * True when a Co-authored-by trailer of the body names an AI coding agent
 * (classifyAuthorKind labels it agent).
 *
 * @param {string|null|undefined} body
 * @returns {boolean}
 */
export function hasAgentCoAuthor(body) {
  return parseCoAuthors(body).some((c) => classifyAuthorKind(c) === AUTHOR_KINDS.AGENT);
}
