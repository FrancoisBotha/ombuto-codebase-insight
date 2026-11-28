// AUTHID-009 (epic 46 FR-224, FR-228): the per-repository author alias list.
// An entry is { authors: [{ name, email }], kind?, standalone? }: the records
// to merge into one identity, an optional kind override for that identity and
// an optional "keep out of the automatic rules" flag. Entries name records by
// (name, email) so they survive a rebuild (raw_author ids are not stable);
// resolveAuthorAliases turns them into the {authorId, mergeWith?, kind?,
// standalone?} list resolveIdentities takes.
import { describe, it, expect } from 'vitest';
import {
  MAX_AUTHOR_ALIASES,
  normaliseAuthorAliasEntry,
  normaliseAuthorAliases,
  validateAuthorAliases,
  resolveAuthorAliases,
} from '../../../src/shared/history/authorAliases.js';
import { resolveIdentities } from '../../../src/shared/history/authorIdentity.js';

const A = { name: 'Kyohei Fukuda', email: 'kyoheif@example.com' };
const B = { name: 'Kyohei Fukuda', email: 'kyohei@work.example' };
const C = { name: 'ci-runner', email: 'ci@example.com' };

describe('normaliseAuthorAliasEntry', () => {
  it('accepts a merge of two or more records and drops duplicate records', () => {
    const r = normaliseAuthorAliasEntry({ authors: [A, B, { ...A }] });
    expect(r).toEqual({ ok: true, value: { authors: [A, B] } });
  });

  it('keeps a valid kind and a true standalone flag, and nothing else', () => {
    expect(normaliseAuthorAliasEntry({ authors: [C], kind: 'bot', extra: 1 })).toEqual({ ok: true, value: { authors: [C], kind: 'bot' } });
    expect(normaliseAuthorAliasEntry({ authors: [A], standalone: true })).toEqual({ ok: true, value: { authors: [A], standalone: true } });
    expect(normaliseAuthorAliasEntry({ authors: [A, B], standalone: false, kind: 'human' })).toEqual({
      ok: true,
      value: { authors: [A, B], kind: 'human' },
    });
  });

  it('keeps names and emails as git wrote them (exact match), allowing an empty email', () => {
    const r = normaliseAuthorAliasEntry({ authors: [{ name: 'X Y', email: '' }], kind: 'agent' });
    expect(r).toEqual({ ok: true, value: { authors: [{ name: 'X Y', email: '' }], kind: 'agent' } });
  });

  it('rejects malformed entries with a message', () => {
    for (const bad of [
      null,
      'x',
      { authors: [] },
      { authors: 'A' },
      { authors: [{ name: '', email: 'a@b' }], kind: 'bot' },
      { authors: [{ name: 'A' }], kind: 'bot' },
      { authors: [{ name: 5, email: 'a@b' }], kind: 'bot' },
      { authors: [C], kind: 'robot' },
      { authors: [C], standalone: 'yes' },
      // One record, no kind, not standalone: does nothing.
      { authors: [C] },
    ]) {
      const r = normaliseAuthorAliasEntry(bad);
      expect(r.ok, JSON.stringify(bad)).toBe(false);
      expect(r.message).toEqual(expect.any(String));
    }
  });
});

describe('validateAuthorAliases / normaliseAuthorAliases', () => {
  it('validates a list, dropping duplicate entries', () => {
    const list = [{ authors: [A, B] }, { authors: [A, B] }, { authors: [C], kind: 'bot' }];
    expect(validateAuthorAliases(list)).toEqual({ ok: true, value: [{ authors: [A, B] }, { authors: [C], kind: 'bot' }] });
  });

  it('rejects a non-array, an invalid entry (naming it) and too many entries', () => {
    expect(validateAuthorAliases('x').ok).toBe(false);
    const bad = validateAuthorAliases([{ authors: [A, B] }, { authors: [C], kind: 'robot' }]);
    expect(bad.ok).toBe(false);
    expect(bad.message).toMatch(/2/);
    const many = Array.from({ length: MAX_AUTHOR_ALIASES + 1 }, (_, i) => ({ authors: [{ name: `n${i}`, email: '' }], kind: 'bot' }));
    expect(validateAuthorAliases(many).ok).toBe(false);
  });

  it('normalise (stored values) drops corrupt entries instead of failing', () => {
    expect(normaliseAuthorAliases('oops')).toEqual([]);
    expect(normaliseAuthorAliases([{ authors: [A, B] }, 5, { authors: [] }, { authors: [C], kind: 'bot' }])).toEqual([
      { authors: [A, B] },
      { authors: [C], kind: 'bot' },
    ]);
  });
});

describe('resolveAuthorAliases', () => {
  const authors = [
    { id: 3, ...A },
    { id: 5, ...B },
    { id: 7, ...C },
    { id: 9, name: 'Kyohei Fukuda', email: 'kyohei@MacBook-Pro.local' },
  ];

  it('resolves entries to author ids by exact (name, email)', () => {
    const aliases = resolveAuthorAliases(
      [{ authors: [B, A, authors[3]] }, { authors: [C], kind: 'human' }, { authors: [authors[3]], standalone: true }],
      authors,
    );
    expect(aliases).toEqual([
      { authorId: 5, mergeWith: 3 },
      { authorId: 9, mergeWith: 3 },
      { authorId: 7, kind: 'human' },
      { authorId: 9, standalone: true },
    ]);
  });

  it('puts a kind on the merged group and marks every record of a standalone entry', () => {
    expect(resolveAuthorAliases([{ authors: [A, B], kind: 'bot', standalone: true }], authors)).toEqual([
      { authorId: 3, standalone: true },
      { authorId: 5, standalone: true },
      { authorId: 5, mergeWith: 3 },
      { authorId: 3, kind: 'bot' },
    ]);
  });

  it('skips records the database does not have (no exact match), and entries left with nothing to do', () => {
    const missing = { name: 'Nobody', email: 'nobody@example.com' };
    expect(resolveAuthorAliases([{ authors: [A, missing] }, { authors: [missing], kind: 'bot' }], authors)).toEqual([]);
    expect(resolveAuthorAliases([{ authors: [{ name: 'kyohei fukuda', email: A.email }, B] }], authors)).toEqual([]);
    expect(resolveAuthorAliases([], authors)).toEqual([]);
    expect(resolveAuthorAliases(null, authors)).toEqual([]);
  });

  it('feeds resolveIdentities: a merge joins identities, standalone splits a record off, kind overrides', () => {
    const rows = [
      { id: 1, name: 'hand-dot', email: 'kyoheif@example.com', commitCount: 4 },
      { id: 2, name: 'Kyohei Fukuda', email: 'kyoheif@example.com', commitCount: 3 },
      { id: 3, name: 'Kyohei Fukuda', email: 'kyohei@work.example', commitCount: 2 },
      { id: 4, name: 'ci-runner', email: 'ci@example.com', commitCount: 2 },
    ];
    const entries = [
      { authors: [{ name: 'Kyohei Fukuda', email: 'kyohei@work.example' }, { name: 'hand-dot', email: 'kyoheif@example.com' }] },
      { authors: [{ name: 'Kyohei Fukuda', email: 'kyoheif@example.com' }], standalone: true },
      { authors: [{ name: 'ci-runner', email: 'ci@example.com' }], kind: 'bot' },
    ];
    const ids = resolveIdentities(rows, { aliases: resolveAuthorAliases(entries, rows) });
    expect(ids.get(3)).toMatchObject({ identityId: 1, mergeRule: 'alias' });
    expect(ids.get(2)).toMatchObject({ identityId: 2, mergeRule: 'none' });
    expect(ids.get(4)).toMatchObject({ identityId: 4, kind: 'bot' });
  });
});
