// Repository Settings → Contributors (epic 46 FR-228, AUTHID-010): pure
// helpers behind components/settings/ContributorsSection.vue. They turn the
// user's actions into the per-repo author alias list main stores (AUTHID-009,
// src/shared/history/authorAliases.js): an entry is
// { authors: [{ name, email }], kind?, standalone? }, records named by git's
// exact (name, email) because raw_author ids change on a rebuild.
//   merge    one entry listing every member record of the chosen identities;
//   split    { authors: [record], standalone: true }, and the record leaves
//            earlier merge entries;
//   kind     { authors: [identity record], kind }: an override applies to the
//            whole identity the record ends up in.
// Dismissed suggestions are a renderer-side memory (localStorage, per repo):
// they change nothing in the analysis.
import { AUTHOR_KINDS } from '../../shared/history/authorIdentity.js';

const RULE_LABELS = Object.freeze({
  mailmap: '.mailmap',
  email: 'Same email',
  noreply: 'GitHub noreply',
  alias: 'Your merge',
  none: 'Own record',
});

/** The label for a member record's metric_author.merge_rule. */
export const mergeRuleLabel = (rule) => RULE_LABELS[rule] ?? RULE_LABELS.none;

const BADGES = Object.freeze({
  human: { label: 'Human', bg: 'var(--om-tone-neutral-bg)', fg: 'var(--om-tone-neutral-fg)' },
  bot: { label: 'Bot', bg: 'var(--om-tone-yellow-bg)', fg: 'var(--om-tone-yellow-fg)' },
  agent: { label: 'Agent', bg: 'var(--om-tone-blue-bg)', fg: 'var(--om-tone-blue-fg)' },
});

/** The badge for an identity kind: { label, bg, fg }. */
export const kindBadge = (kind) => BADGES[kind] ?? BADGES.human;

/** The kinds the user can choose, in menu order. */
export const KIND_OPTIONS = Object.freeze([AUTHOR_KINDS.HUMAN, AUTHOR_KINDS.BOT, AUTHOR_KINDS.AGENT]);

const recordKey = (a) => `${a.name}\u0000${a.email}`;
const record = (member) => ({ name: member.name, email: member.email });
const copyEntry = (e) => {
  const out = { authors: e.authors.map(record) };
  if (e.kind) out.kind = e.kind;
  if (e.standalone === true) out.standalone = true;
  return out;
};
/** An entry still does something: merges two records, sets a kind or is standalone. */
const useful = (e) => e.authors.length >= 2 || !!e.kind || e.standalone === true;
const list = (aliases) => (Array.isArray(aliases) ? aliases.map(copyEntry) : []);

/**
 * Merges two or more identities: one alias entry naming every member record.
 * Standalone entries for those records are dropped (they would undo nothing,
 * but they are no longer what the user wants). Fewer than two identities: the
 * list unchanged.
 */
export function mergeIdentities(aliases, identities) {
  const out = list(aliases);
  const chosen = (identities ?? []).filter(Boolean);
  if (chosen.length < 2) return out;
  const authors = [];
  const seen = new Set();
  for (const identity of chosen) {
    for (const member of identity.members ?? []) {
      const key = recordKey(member);
      if (seen.has(key)) continue;
      seen.add(key);
      authors.push(record(member));
    }
  }
  const kept = out
    .map((e) => (e.standalone && e.authors.some((a) => seen.has(recordKey(a))) ? { ...e, standalone: undefined } : e))
    .map(copyEntry)
    .filter(useful);
  return [...kept, { authors }];
}

/**
 * Splits `member` out of `identity`: it leaves every earlier merge entry and
 * gets a standalone entry, so the automatic rules (mailmap, email, noreply)
 * no longer join it to the others.
 */
export function splitMember(aliases, identity, member) {
  const key = recordKey(member);
  const out = list(aliases)
    .map((e) => (e.authors.length >= 2 ? { ...e, authors: e.authors.filter((a) => recordKey(a) !== key) } : e))
    .filter((e) => !(e.authors.length === 1 && recordKey(e.authors[0]) === key && !e.kind))
    .filter(useful);
  return [...out, { authors: [record(member)], standalone: true }];
}

/**
 * Sets the kind of `identity`: earlier kind overrides on its records are
 * removed (a merge entry keeps its merge) and one { authors: [identity
 * record], kind } entry is added. Throws for a kind other than human, bot or agent.
 */
export function setIdentityKind(aliases, identity, kind) {
  if (!KIND_OPTIONS.includes(kind)) throw new TypeError(`Unknown author kind ${JSON.stringify(kind)}`);
  const members = identity?.members ?? [];
  const keys = new Set(members.map(recordKey));
  const out = list(aliases)
    .map((e) => {
      if (!e.kind || !e.authors.some((a) => keys.has(recordKey(a)))) return e;
      const { kind: _dropped, ...rest } = e;
      return rest;
    })
    .filter(useful);
  const head = members.find((mb) => mb.authorId === identity.identityId) ?? members[0];
  if (!head) return out;
  return [...out, { authors: [record(head)], kind }];
}

/** A stable key for a suggestion (the same-name group). */
export const suggestionKey = (s) => String(s?.name ?? '').trim().toLowerCase();

/**
 * The suggestions to show, each with its identities: not dismissed, every
 * identity still in the list, and not already covered by a saved merge entry
 * naming a record of each identity (accepted, waiting for a re-analysis).
 */
export function visibleSuggestions(suggestions, identities, aliases, dismissed) {
  const byId = new Map((identities ?? []).map((i) => [i.identityId, i]));
  const merges = list(aliases).filter((e) => e.authors.length >= 2).map((e) => new Set(e.authors.map(recordKey)));
  const out = [];
  for (const s of suggestions ?? []) {
    if (dismissed?.has(suggestionKey(s))) continue;
    const group = (s.identityIds ?? []).map((id) => byId.get(id));
    if (group.length < 2 || group.some((i) => !i)) continue;
    const covered = merges.some((keys) => group.every((i) => i.members.some((mb) => keys.has(recordKey(mb)))));
    if (covered) continue;
    out.push({ ...s, key: suggestionKey(s), identities: group });
  }
  return out;
}

const STORAGE_KEY = 'insight.contributors.dismissedSuggestions';

function readAll() {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '{}');
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

/** The repo's dismissed suggestion keys. */
export function loadDismissedSuggestions(repoId) {
  const keys = readAll()[repoId];
  return new Set(Array.isArray(keys) ? keys.filter((k) => typeof k === 'string') : []);
}

/** Remembers a dismissed suggestion for the repo; returns the updated set. */
export function dismissSuggestion(repoId, suggestion) {
  const set = loadDismissedSuggestions(repoId);
  set.add(suggestionKey(suggestion));
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify({ ...readAll(), [repoId]: [...set] }));
  } catch {
    // Storage unavailable: the dismissal lasts for this screen only.
  }
  return set;
}
