// Identity and author-kind rules (AUTHID-001, epic 46 FR-224, NFR-080): the
// deterministic merge rules that group raw_author records into identities,
// the human / bot / agent classification, user aliases and the same-name
// merge suggestions. Pure functions; no database.
import { describe, it, expect } from 'vitest';
import {
  AUTHOR_KINDS,
  MERGE_RULES,
  KNOWN_AGENTS,
  classifyAuthorKind,
  resolveIdentities,
  suggestMerges,
} from '../../../src/shared/history/authorIdentity.js';

/** A raw_author-shaped record; mailmap fields default to "not stored". */
function author(id, name, email, commitCount = 1, mailmapName = null, mailmapEmail = null) {
  return { id, name, email, commitCount, mailmapName, mailmapEmail };
}

describe('exports', () => {
  it('lists the three kinds and the five merge rules', () => {
    expect(AUTHOR_KINDS).toEqual({ HUMAN: 'human', BOT: 'bot', AGENT: 'agent' });
    expect(MERGE_RULES).toEqual({
      NONE: 'none',
      MAILMAP: 'mailmap',
      EMAIL: 'email',
      NOREPLY: 'noreply',
      ALIAS: 'alias',
    });
    expect(Object.isFrozen(AUTHOR_KINDS)).toBe(true);
    expect(Object.isFrozen(MERGE_RULES)).toBe(true);
    expect(Array.isArray(KNOWN_AGENTS)).toBe(true);
    expect(KNOWN_AGENTS.length).toBeGreaterThan(5);
  });
});

describe('classifyAuthorKind', () => {
  it.each([
    ['Cursor Agent', 'cursoragent@cursor.com'],
    ['devin-ai-integration[bot]', '158243242+devin-ai-integration[bot]@users.noreply.github.com'],
    ['Devin AI', '158243242+devin-ai-integration[bot]@users.noreply.github.com'],
    ['copilot-swe-agent[bot]', '198982749+Copilot@users.noreply.github.com'],
    ['Copilot', '198982749+Copilot@users.noreply.github.com'],
    ['google-labs-jules[bot]', '161369871+google-labs-jules[bot]@users.noreply.github.com'],
    ['Claude', 'noreply@anthropic.com'],
  ])('%s <%s> is an agent', (name, email) => {
    expect(classifyAuthorKind({ name, email })).toBe('agent');
  });

  it('matches the agent names case-insensitively and with no email', () => {
    expect(classifyAuthorKind({ name: 'cursor agent', email: '' })).toBe('agent');
    expect(classifyAuthorKind({ name: 'DEVIN AI', email: null })).toBe('agent');
  });

  it('recognises every KNOWN_AGENTS entry by its names and emails', () => {
    for (const entry of KNOWN_AGENTS) {
      for (const name of entry.names ?? []) {
        expect(classifyAuthorKind({ name, email: 'someone@example.com' }), name).toBe('agent');
      }
      for (const email of entry.emails ?? []) {
        expect(classifyAuthorKind({ name: 'X', email }), email).toBe('agent');
      }
    }
  });

  it.each([
    ['dependabot[bot]', '49699333+dependabot[bot]@users.noreply.github.com'],
    ['some-tool[bot]', 'tool@example.com'],
    ['Some-Tool[BOT]', 'tool@example.com'],
    ['dependabot', 'support@dependabot.com'],
    ['renovate', 'bot@renovateapp.com'],
    ['github-actions', 'action@github.com'],
    ['GitHub', 'noreply@github.com'],
  ])('%s <%s> is a bot', (name, email) => {
    expect(classifyAuthorKind({ name, email })).toBe('bot');
  });

  it('agent wins over bot (a [bot] name on the agent list)', () => {
    expect(classifyAuthorKind({ name: 'devin-ai-integration[bot]', email: 'x@example.com' })).toBe('agent');
    expect(classifyAuthorKind({ name: 'google-labs-jules[bot]', email: '' })).toBe('agent');
  });

  it('anything else is human, including a person named Claude', () => {
    expect(classifyAuthorKind({ name: 'Kyohei Fukuda', email: 'kyohei@example.com' })).toBe('human');
    expect(classifyAuthorKind({ name: 'Claude', email: 'claude.dupont@example.fr' })).toBe('human');
    expect(classifyAuthorKind({ name: 'Robert', email: 'bot@example.com' })).toBe('human');
    expect(classifyAuthorKind({})).toBe('human');
  });
});

describe('resolveIdentities: automatic rules', () => {
  it('returns one entry per author, keyed by author id', () => {
    const result = resolveIdentities([author(7, 'Ann Lee', 'ann@example.com')]);
    expect(result).toBeInstanceOf(Map);
    expect(result.get(7)).toEqual({
      authorId: 7,
      identityId: 7,
      kind: 'human',
      mergeRule: 'none',
      displayName: 'Ann Lee',
    });
  });

  it('merges equal (mailmapName, mailmapEmail) by rule mailmap', () => {
    const result = resolveIdentities([
      author(3, 'ann', 'ann@laptop.local', 1, 'Ann Lee', 'ann@example.com'),
      author(5, 'A. Lee', 'alee@work.example', 1, 'Ann Lee', 'ann@example.com'),
      author(9, 'Bob', 'bob@example.com', 1, 'Bob', 'bob@example.com'),
    ]);
    expect(result.get(3)).toMatchObject({ identityId: 3, mergeRule: 'mailmap', displayName: 'Ann Lee' });
    expect(result.get(5)).toMatchObject({ identityId: 3, mergeRule: 'mailmap', displayName: 'Ann Lee' });
    expect(result.get(9)).toMatchObject({ identityId: 9, mergeRule: 'none' });
  });

  it('a mapped record joins the unmapped record git maps it to', () => {
    const result = resolveIdentities([
      author(2, 'Ann Lee', 'ann@example.com', 10, 'Ann Lee', 'ann@example.com'),
      author(4, 'ann', 'ann@laptop.local', 1, 'Ann Lee', 'ann@example.com'),
    ]);
    expect(result.get(4)).toMatchObject({ identityId: 2, mergeRule: 'mailmap' });
  });

  it('merges equal emails ignoring case by rule email', () => {
    const result = resolveIdentities([
      author(1, 'ann', 'Ann@Example.com'),
      author(2, 'Ann Lee', 'ann@example.com'),
    ]);
    expect(result.get(1)).toMatchObject({ identityId: 1, mergeRule: 'email' });
    expect(result.get(2)).toMatchObject({ identityId: 1, mergeRule: 'email' });
  });

  it('two records differing only in email case are rule email, not mailmap', () => {
    const result = resolveIdentities([
      author(1, 'Ann', 'Ann@Example.com', 1, 'Ann', 'Ann@Example.com'),
      author(2, 'Ann', 'ann@example.com', 1, 'Ann', 'ann@example.com'),
    ]);
    expect(result.get(2)).toMatchObject({ identityId: 1, mergeRule: 'email' });
  });

  it('merges GitHub noreply addresses with the same numeric id by rule noreply', () => {
    const result = resolveIdentities([
      author(10, 'octo', '583231+octocat@users.noreply.github.com'),
      author(11, 'The Octocat', '583231+octo-renamed@users.noreply.github.com'),
      author(12, 'Other', '999+octocat-two@users.noreply.github.com'),
    ]);
    expect(result.get(11)).toMatchObject({ identityId: 10, mergeRule: 'noreply' });
    expect(result.get(12)).toMatchObject({ identityId: 12, mergeRule: 'none' });
  });

  it('merges GitHub noreply addresses with the same login by rule noreply', () => {
    const result = resolveIdentities([
      author(20, 'octo', 'octocat@users.noreply.github.com'),
      author(21, 'The Octocat', '583231+OctoCat@users.noreply.github.com'),
    ]);
    expect(result.get(21)).toMatchObject({ identityId: 20, mergeRule: 'noreply' });
  });

  it('merges transitively and labels each record by the first rule that links it', () => {
    const result = resolveIdentities([
      author(1, 'ann', 'ann@example.com'),
      author(2, 'Ann', 'ANN@example.com'),
      author(3, 'Ann', '42+ann@users.noreply.github.com'),
      author(4, 'Ann L', '42+ann-lee@users.noreply.github.com'),
    ]);
    expect([1, 2, 3, 4].map((id) => result.get(id).identityId)).toEqual([1, 1, 3, 3]);
    expect(result.get(3).mergeRule).toBe('noreply');

    const chained = resolveIdentities([
      author(1, 'ann', '42+ann@users.noreply.github.com'),
      author(2, 'Ann', '42+ann-lee@users.noreply.github.com'),
      author(3, 'Ann', '42+ANN-LEE@users.noreply.github.com'),
    ]);
    expect([1, 2, 3].map((id) => chained.get(id).identityId)).toEqual([1, 1, 1]);
    expect(chained.get(1).mergeRule).toBe('noreply');
    expect(chained.get(2).mergeRule).toBe('email');
    expect(chained.get(3).mergeRule).toBe('email');
  });

  it('never merges on name (NFR-080): same name, different emails stay apart', () => {
    const result = resolveIdentities([
      author(1, 'Ann Lee', 'ann@home.example'),
      author(2, 'Ann Lee', 'ann@work.example'),
      author(3, 'ann lee', 'lee@other.example'),
    ]);
    expect(new Set([1, 2, 3].map((id) => result.get(id).identityId)).size).toBe(3);
    for (const id of [1, 2, 3]) expect(result.get(id).mergeRule).toBe('none');
  });

  it('does not merge on empty emails or empty mailmap fields', () => {
    const result = resolveIdentities([
      author(1, 'A', '', 1, '', ''),
      author(2, 'B', '', 1, '', ''),
      author(3, 'C', null),
      author(4, 'D', null),
    ]);
    expect(new Set([1, 2, 3, 4].map((id) => result.get(id).identityId)).size).toBe(4);
  });

  it('returns an empty map for no authors', () => {
    expect(resolveIdentities([]).size).toBe(0);
    expect(resolveIdentities([], { aliases: [] }).size).toBe(0);
  });
});

describe('resolveIdentities: kind and display name', () => {
  it('a group with any human record is human', () => {
    const result = resolveIdentities([
      author(1, 'Cursor Agent', 'shared@example.com', 50),
      author(2, 'Ann Lee', 'shared@example.com', 3),
    ]);
    expect(result.get(1).kind).toBe('human');
    expect(result.get(2).kind).toBe('human');
  });

  it('a machine-only group is agent if any record is an agent, else bot', () => {
    const agent = resolveIdentities([
      author(1, 'ci[bot]', 'ci@example.com'),
      author(2, 'Cursor Agent', 'CI@example.com'),
    ]);
    expect(agent.get(1).kind).toBe('agent');
    const bot = resolveIdentities([author(1, 'dependabot[bot]', '49699333+dependabot[bot]@users.noreply.github.com')]);
    expect(bot.get(1).kind).toBe('bot');
  });

  it('display name is the record with the most commits, ties to the lowest id', () => {
    const result = resolveIdentities([
      author(5, 'ann', 'ann@example.com', 3),
      author(2, 'Ann Lee', 'ANN@example.com', 10),
      author(9, 'A. Lee', 'Ann@example.com', 10),
    ]);
    expect(result.get(5)).toMatchObject({ identityId: 2, displayName: 'Ann Lee' });
    expect(result.get(9).displayName).toBe('Ann Lee');

    const tie = resolveIdentities([
      author(9, 'Later', 'x@example.com', 4),
      author(3, 'Earlier', 'X@example.com', 4),
    ]);
    expect(tie.get(9).displayName).toBe('Earlier');
  });

  it('a missing commitCount counts as zero', () => {
    const result = resolveIdentities([
      { id: 1, name: 'none', email: 'x@example.com' },
      { id: 2, name: 'some', email: 'X@example.com', commitCount: 1 },
    ]);
    expect(result.get(1).displayName).toBe('some');
  });

  it('the mailmap name wins over the most-commits name', () => {
    const result = resolveIdentities([
      author(1, 'ann', 'ann@example.com', 500, 'ann', 'ann@example.com'),
      author(2, 'annie', 'ANN@example.com', 2, 'Ann Lee', 'ann@example.com'),
    ]);
    expect(result.get(1).displayName).toBe('Ann Lee');
  });

  it('the result is independent of input order', () => {
    const authors = [
      author(1, 'hand-dot', 'k@example.com', 581),
      author(2, 'Kyohei Fukuda', 'K@example.com', 385),
      author(3, 'Kyohei', 'k@example.com', 5),
    ];
    const a = resolveIdentities(authors);
    const b = resolveIdentities([...authors].reverse());
    for (const id of [1, 2, 3]) expect(b.get(id)).toEqual(a.get(id));
  });
});

describe('resolveIdentities: user aliases', () => {
  it('merges a record into another identity by rule alias', () => {
    const result = resolveIdentities(
      [author(1, 'Ann Lee', 'ann@home.example', 5), author(2, 'Ann Lee', 'ann@work.example', 9)],
      { aliases: [{ authorId: 2, mergeWith: 1 }] },
    );
    expect(result.get(1)).toMatchObject({ identityId: 1, mergeRule: 'alias', displayName: 'Ann Lee' });
    expect(result.get(2)).toMatchObject({ identityId: 1, mergeRule: 'alias' });
  });

  it('an alias joins whole groups and a record linked by an earlier rule keeps that rule', () => {
    const result = resolveIdentities(
      [
        author(1, 'Ann', 'ann@example.com'),
        author(2, 'Ann', 'ANN@example.com'),
        author(3, 'Ann Lee', 'lee@work.example'),
      ],
      { aliases: [{ authorId: 3, mergeWith: 2 }] },
    );
    expect([1, 2, 3].map((id) => result.get(id).identityId)).toEqual([1, 1, 1]);
    expect(result.get(1).mergeRule).toBe('email');
    expect(result.get(2).mergeRule).toBe('email');
    expect(result.get(3).mergeRule).toBe('alias');
  });

  it('forces a kind on a record', () => {
    const result = resolveIdentities(
      [author(1, 'release-robot', 'release@example.com'), author(2, 'Ann', 'ann@example.com')],
      { aliases: [{ authorId: 1, kind: 'bot' }, { authorId: 2, kind: 'agent' }] },
    );
    expect(result.get(1).kind).toBe('bot');
    expect(result.get(2).kind).toBe('agent');
  });

  it('a forced kind overrides the group kind', () => {
    const result = resolveIdentities(
      [author(1, 'Cursor Agent', 'cursoragent@cursor.com'), author(2, 'cursor', 'CursorAgent@cursor.com')],
      { aliases: [{ authorId: 1, kind: 'human' }] },
    );
    expect(result.get(1).kind).toBe('human');
    expect(result.get(2).kind).toBe('human');
  });

  it('ignores an unknown kind', () => {
    const result = resolveIdentities([author(1, 'Ann', 'ann@example.com')], {
      aliases: [{ authorId: 1, kind: 'robot' }],
    });
    expect(result.get(1).kind).toBe('human');
  });

  it('splits a record out of an automatic group with standalone', () => {
    const result = resolveIdentities(
      [
        author(1, 'Ann', 'shared@example.com', 3),
        author(2, 'Bob', 'SHARED@example.com', 9),
        author(3, 'Ann', 'Shared@example.com', 1),
      ],
      { aliases: [{ authorId: 2, standalone: true }] },
    );
    expect(result.get(2)).toMatchObject({ identityId: 2, mergeRule: 'none', displayName: 'Bob' });
    expect(result.get(1)).toMatchObject({ identityId: 1, mergeRule: 'email', displayName: 'Ann' });
    expect(result.get(3).identityId).toBe(1);
  });

  it('ignores aliases that name unknown authors', () => {
    const result = resolveIdentities([author(1, 'Ann', 'ann@example.com')], {
      aliases: [{ authorId: 1, mergeWith: 99 }, { authorId: 99, kind: 'bot' }, null],
    });
    expect(result.get(1)).toMatchObject({ identityId: 1, mergeRule: 'none', kind: 'human' });
  });
});

describe('suggestMerges', () => {
  it('suggests human identities that share a multi-word name, case-insensitively', () => {
    const authors = [
      author(1, 'Ann Lee', 'ann@home.example'),
      author(2, 'ann  LEE', 'ann@work.example'),
      author(3, 'Bob', 'bob@home.example'),
      author(4, 'Bob', 'bob@work.example'),
    ];
    const identities = resolveIdentities(authors);
    expect(suggestMerges(authors, identities)).toEqual([{ name: 'ann lee', identityIds: [1, 2] }]);
  });

  it('never suggests bots or agents, or a single identity', () => {
    const authors = [
      author(1, 'Cursor Agent', 'cursoragent@cursor.com'),
      author(2, 'Cursor Agent', 'agent@cursor.example'),
      author(3, 'Ann Lee', 'ann@example.com'),
      author(4, 'Ann Lee', 'ANN@example.com'),
    ];
    expect(suggestMerges(authors, resolveIdentities(authors))).toEqual([]);
  });

  it('returns an empty list for no authors', () => {
    expect(suggestMerges([], new Map())).toEqual([]);
  });
});

describe('pdfme cases (epic 46 §2)', () => {
  const authors = [
    author(1, 'hand-dot', 'kyouhei.fukuda0729@gmail.com', 581),
    author(2, 'Kyohei Fukuda', 'kyouhei.fukuda0729@gmail.com', 385),
    author(3, 'Kyohei Fukuda', 'kyoheif@wix.com', 114),
    author(4, 'Kyohei', 'Kyouhei.Fukuda0729@gmail.com', 5),
    author(5, 'dependabot[bot]', '49699333+dependabot[bot]@users.noreply.github.com', 260),
    author(6, 'Cursor Agent', 'cursoragent@cursor.com', 61),
    author(7, 'devin-ai-integration[bot]', '158243242+devin-ai-integration[bot]@users.noreply.github.com', 30),
    author(8, 'Devin AI', '158243242+devin-ai-integration@users.noreply.github.com', 5),
  ];
  const identities = resolveIdentities(authors);

  it('hand-dot, Kyohei Fukuda and Kyohei on the gmail address are one identity by rule email', () => {
    for (const id of [1, 2, 4]) {
      expect(identities.get(id)).toMatchObject({
        identityId: 1,
        kind: 'human',
        mergeRule: 'email',
        displayName: 'hand-dot',
      });
    }
  });

  it('Kyohei Fukuda on the wix address is a separate identity and is suggested', () => {
    expect(identities.get(3)).toMatchObject({ identityId: 3, kind: 'human', mergeRule: 'none' });
    expect(suggestMerges(authors, identities)).toEqual([{ name: 'kyohei fukuda', identityIds: [1, 3] }]);
  });

  it('the two Devin records merge by noreply id and are agent', () => {
    expect(identities.get(7)).toMatchObject({ identityId: 7, kind: 'agent', mergeRule: 'noreply' });
    expect(identities.get(8)).toMatchObject({ identityId: 7, kind: 'agent', mergeRule: 'noreply' });
  });

  it('dependabot is a bot and Cursor Agent an agent, each on its own', () => {
    expect(identities.get(5)).toMatchObject({ identityId: 5, kind: 'bot', mergeRule: 'none' });
    expect(identities.get(6)).toMatchObject({ identityId: 6, kind: 'agent', mergeRule: 'none' });
  });
});
