// The per-repository author alias list (epic 46 FR-224, FR-228; AUTHID-009).
// Main stores it (src/main/settings/authorAliasesStore.js) and passes it to
// every run as START_RUN.authorAliases; the stage runner resolves it to
// author ids for Transform (ctx.authorAliases), which hands it to
// resolveIdentities (src/shared/history/authorIdentity.js).
//
// An entry is { authors: [{ name, email }], kind?, standalone? }:
//   authors     the author records, by git's exact (name, email); two or more
//               records are merged into one identity (merge rule `alias`);
//   kind        'human' | 'bot' | 'agent': overrides the kind of the identity
//               the records end up in;
//   standalone  true: every listed record is kept out of the automatic merge
//               rules (mailmap, email, noreply), so it is its own identity
//               unless this or another entry merges it ("split").
// An entry must do something: merge two records, set a kind or be standalone.
// Records are named, not numbered, because raw_author ids change on a
// rebuild. A record the database does not have is skipped when resolving.
import { AUTHOR_KINDS } from './authorIdentity.js';

/** At most this many entries per repository. */
export const MAX_AUTHOR_ALIASES = 1000;
/** At most this many author records per entry. */
export const MAX_ALIAS_AUTHORS = 200;
const MAX_FIELD_LENGTH = 512;

const KINDS = new Set(Object.values(AUTHOR_KINDS));
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => ({ ok: false, message });
const recordKey = (a) => `${a.name}\u0000${a.email}`;

/**
 * Validates and normalises one entry: duplicate records dropped, only the
 * known fields kept, `standalone` kept only when true.
 * @param {unknown} entry
 * @returns {{ok: true, value: {authors: Array<{name: string, email: string}>, kind?: string, standalone?: true}} | {ok: false, message: string}}
 */
export function normaliseAuthorAliasEntry(entry) {
  if (!isPlainObject(entry)) return fail('An author alias must be an object with an authors list.');
  if (!Array.isArray(entry.authors) || entry.authors.length === 0) return fail('An author alias needs at least one author record.');
  if (entry.authors.length > MAX_ALIAS_AUTHORS) return fail(`An author alias can list at most ${MAX_ALIAS_AUTHORS} author records.`);
  const authors = [];
  const seen = new Set();
  for (const a of entry.authors) {
    if (!isPlainObject(a) || typeof a.name !== 'string' || typeof a.email !== 'string') {
      return fail('Each author record needs a name and an email (text).');
    }
    if (a.name.trim() === '') return fail('An author record needs a name.');
    if (a.name.length > MAX_FIELD_LENGTH || a.email.length > MAX_FIELD_LENGTH) return fail('An author name or email is too long.');
    const record = { name: a.name, email: a.email };
    const key = recordKey(record);
    if (seen.has(key)) continue;
    seen.add(key);
    authors.push(record);
  }
  if (entry.kind !== undefined && entry.kind !== null && !KINDS.has(entry.kind)) {
    return fail(`An author kind must be human, bot or agent, not ${JSON.stringify(entry.kind)}.`);
  }
  if (entry.standalone !== undefined && typeof entry.standalone !== 'boolean') {
    return fail('An author alias standalone flag must be true or false.');
  }
  const value = { authors };
  if (KINDS.has(entry.kind)) value.kind = entry.kind;
  if (entry.standalone === true) value.standalone = true;
  if (authors.length < 2 && !value.kind && !value.standalone) {
    return fail('An author alias must merge two records, set a kind or keep a record separate.');
  }
  return { ok: true, value };
}

const entryKey = (e) => JSON.stringify([e.authors.map(recordKey), e.kind ?? null, e.standalone === true]);

/**
 * Validates a whole list for saving: every entry must be valid (the message
 * names the first bad one, 1-based); duplicate entries are dropped.
 * @param {unknown} list
 * @returns {{ok: true, value: Array<object>} | {ok: false, message: string}}
 */
export function validateAuthorAliases(list) {
  if (!Array.isArray(list)) return fail('Author aliases must be a list.');
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const r = normaliseAuthorAliasEntry(list[i]);
    if (!r.ok) return fail(`Author alias ${i + 1}: ${r.message}`);
    const key = entryKey(r.value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r.value);
  }
  if (out.length > MAX_AUTHOR_ALIASES) return fail(`At most ${MAX_AUTHOR_ALIASES} author aliases can be saved.`);
  return { ok: true, value: out };
}

/**
 * Normalises a stored or received list leniently: corrupt entries are dropped
 * instead of failing the whole list. [] for anything that is not a list.
 * @param {unknown} list
 * @returns {Array<object>}
 */
export function normaliseAuthorAliases(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of list) {
    const r = normaliseAuthorAliasEntry(entry);
    if (!r.ok) continue;
    const key = entryKey(r.value);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(r.value);
    if (out.length >= MAX_AUTHOR_ALIASES) break;
  }
  return out;
}

/**
 * Resolves entries to the alias list resolveIdentities takes, matching each
 * record to a raw_author row by exact (name, email). Per entry, in order:
 * `{authorId, standalone: true}` for every matched record of a standalone
 * entry, `{authorId, mergeWith}` joining every other matched record to the
 * lowest matched id, and `{authorId, kind}` on that lowest id. Unmatched records are skipped;
 * a merge needs two matched records.
 *
 * @param {unknown} entries  the stored alias list
 * @param {Array<{id: number, name: string, email: string}>} authors  raw_author rows
 * @returns {Array<{authorId: number, mergeWith?: number, kind?: string, standalone?: true}>}
 */
export function resolveAuthorAliases(entries, authors) {
  const list = normaliseAuthorAliases(entries);
  if (list.length === 0) return [];
  const idOf = new Map();
  for (const a of authors ?? []) {
    if (a && Number.isInteger(a.id) && typeof a.name === 'string' && typeof a.email === 'string') idOf.set(recordKey(a), a.id);
  }
  const out = [];
  for (const entry of list) {
    const ids = [];
    for (const record of entry.authors) {
      const id = idOf.get(recordKey(record));
      if (id !== undefined && !ids.includes(id)) ids.push(id);
    }
    if (ids.length === 0) continue;
    ids.sort((a, b) => a - b);
    if (entry.standalone) for (const id of ids) out.push({ authorId: id, standalone: true });
    for (const id of ids.slice(1)) out.push({ authorId: id, mergeWith: ids[0] });
    if (entry.kind) out.push({ authorId: ids[0], kind: entry.kind });
  }
  return out;
}
