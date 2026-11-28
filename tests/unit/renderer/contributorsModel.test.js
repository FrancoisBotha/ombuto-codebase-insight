// @vitest-environment happy-dom
// AUTHID-010 (epic 46 FR-228): the pure model behind Repository Settings →
// Contributors. It turns the user's merge, split and kind actions into the
// author alias list main stores (src/shared/history/authorAliases.js) and
// decides which suggested merges are still shown.
import { describe, it, expect, beforeEach } from 'vitest';
import {
  mergeRuleLabel,
  kindBadge,
  mergeIdentities,
  splitMember,
  setIdentityKind,
  visibleSuggestions,
  suggestionKey,
  loadDismissedSuggestions,
  dismissSuggestion,
} from '../../../src/renderer/lib/contributorsModel.js';
import { validateAuthorAliases } from '../../../src/shared/history/authorAliases.js';

const m = (authorId, name, email, mergeRule = 'none', commitCount = 1) => ({ authorId, name, email, mailmapName: null, mailmapEmail: null, commitCount, mergeRule });

const KYOHEI = {
  identityId: 1, displayName: 'Kyohei Fukuda', kind: 'human', commitCount: 499,
  members: [m(1, 'Kyohei Fukuda', 'k@a.com', 'none', 385), m(4, 'Kyohei Fukuda', 'K@A.com', 'email', 114)],
};
const KYOHEI2 = { identityId: 2, displayName: 'Kyohei Fukuda', kind: 'human', commitCount: 5, members: [m(2, 'Kyohei Fukuda', 'k@home.local', 'none', 5)] };
const DEPENDABOT = { identityId: 3, displayName: 'dependabot[bot]', kind: 'bot', commitCount: 260, members: [m(3, 'dependabot[bot]', 'bot@github.com', 'none', 260)] };

describe('contributorsModel (AUTHID-010)', () => {
  beforeEach(() => globalThis.localStorage?.clear?.());

  it('labels every merge rule and kind', () => {
    expect(mergeRuleLabel('mailmap')).toBe('.mailmap');
    expect(mergeRuleLabel('email')).toBe('Same email');
    expect(mergeRuleLabel('noreply')).toBe('GitHub noreply');
    expect(mergeRuleLabel('alias')).toBe('Your merge');
    expect(mergeRuleLabel('none')).toBe('Own record');
    expect(kindBadge('human').label).toBe('Human');
    expect(kindBadge('bot').label).toBe('Bot');
    expect(kindBadge('agent').label).toBe('Agent');
  });

  it('merges two or more identities into one alias entry naming every member record', () => {
    const next = mergeIdentities([], [KYOHEI, KYOHEI2]);
    expect(next).toEqual([
      { authors: [{ name: 'Kyohei Fukuda', email: 'k@a.com' }, { name: 'Kyohei Fukuda', email: 'K@A.com' }, { name: 'Kyohei Fukuda', email: 'k@home.local' }] },
    ]);
    expect(validateAuthorAliases(next).ok).toBe(true);
    // Fewer than two identities: nothing to merge.
    expect(mergeIdentities([], [KYOHEI])).toEqual([]);
  });

  it('a merge drops standalone entries of the merged records', () => {
    const prior = [{ authors: [{ name: 'Kyohei Fukuda', email: 'k@home.local' }], standalone: true }];
    const next = mergeIdentities(prior, [KYOHEI, KYOHEI2]);
    expect(next.some((e) => e.standalone)).toBe(false);
    expect(next).toHaveLength(1);
  });

  it('splits a member record out: standalone entry, and it leaves earlier merges', () => {
    const merged = mergeIdentities([], [KYOHEI, KYOHEI2]);
    const identity = { ...KYOHEI, members: [...KYOHEI.members, ...KYOHEI2.members] };
    const next = splitMember(merged, identity, identity.members[2]);
    expect(next).toContainEqual({ authors: [{ name: 'Kyohei Fukuda', email: 'k@home.local' }], standalone: true });
    const merge = next.find((e) => e.authors.length > 1);
    expect(merge.authors).not.toContainEqual({ name: 'Kyohei Fukuda', email: 'k@home.local' });
    expect(validateAuthorAliases(next).ok).toBe(true);
  });

  it('a split that empties a merge entry drops it', () => {
    const prior = [{ authors: [{ name: 'A B', email: 'a@x' }, { name: 'A B', email: 'b@x' }] }];
    const identity = { identityId: 1, displayName: 'A B', kind: 'human', commitCount: 2, members: [m(1, 'A B', 'a@x'), m(2, 'A B', 'b@x', 'alias')] };
    const next = splitMember(prior, identity, identity.members[1]);
    expect(next).toEqual([{ authors: [{ name: 'A B', email: 'b@x' }], standalone: true }]);
  });

  it('sets a kind on the identity record and replaces an earlier kind', () => {
    let next = setIdentityKind([], DEPENDABOT, 'agent');
    expect(next).toEqual([{ authors: [{ name: 'dependabot[bot]', email: 'bot@github.com' }], kind: 'agent' }]);
    next = setIdentityKind(next, { ...DEPENDABOT, kind: 'agent' }, 'human');
    expect(next).toEqual([{ authors: [{ name: 'dependabot[bot]', email: 'bot@github.com' }], kind: 'human' }]);
    expect(validateAuthorAliases(next).ok).toBe(true);
    expect(() => setIdentityKind([], DEPENDABOT, 'robot')).toThrow();
  });

  it('a kind change keeps merges but moves their kind to the new value', () => {
    const prior = [{ authors: [{ name: 'Kyohei Fukuda', email: 'k@a.com' }, { name: 'Kyohei Fukuda', email: 'k@home.local' }], kind: 'bot' }];
    const next = setIdentityKind(prior, KYOHEI, 'human');
    expect(next[0]).toEqual({ authors: prior[0].authors });
    expect(next).toContainEqual({ authors: [{ name: 'Kyohei Fukuda', email: 'k@a.com' }], kind: 'human' });
  });

  it('hides dismissed suggestions and those a saved merge already covers', () => {
    const identities = [KYOHEI, KYOHEI2, DEPENDABOT];
    const suggestions = [{ name: 'Kyohei Fukuda', identityIds: [1, 2] }];
    const shown = visibleSuggestions(suggestions, identities, [], new Set());
    expect(shown).toHaveLength(1);
    expect(shown[0].identities.map((i) => i.identityId)).toEqual([1, 2]);
    expect(visibleSuggestions(suggestions, identities, [], new Set([suggestionKey(suggestions[0])]))).toEqual([]);
    expect(visibleSuggestions(suggestions, identities, mergeIdentities([], [KYOHEI, KYOHEI2]), new Set())).toEqual([]);
  });

  it('remembers dismissed suggestions per repository', () => {
    const s = { name: 'Kyohei Fukuda', identityIds: [1, 2] };
    expect(loadDismissedSuggestions('ra').size).toBe(0);
    dismissSuggestion('ra', s);
    expect(loadDismissedSuggestions('ra').has(suggestionKey(s))).toBe(true);
    expect(loadDismissedSuggestions('rb').size).toBe(0);
  });
});
