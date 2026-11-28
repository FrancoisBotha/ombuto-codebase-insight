// Co-authored-by trailer parsing (AUTHID-006, epic 46 FR-226).
import { describe, it, expect } from 'vitest';
import { parseCoAuthors, hasAgentCoAuthor } from '../../../src/shared/history/commitTrailers.js';

describe('parseCoAuthors', () => {
  it('returns [] for no body, an empty body or a body without trailers', () => {
    expect(parseCoAuthors(null)).toEqual([]);
    expect(parseCoAuthors(undefined)).toEqual([]);
    expect(parseCoAuthors('')).toEqual([]);
    expect(parseCoAuthors('Fixes the parser.\n\nMore detail here.')).toEqual([]);
  });

  it('reads several trailers from the trailer block, keeping their order', () => {
    const body = [
      'Rework the loader.',
      '',
      'Signed-off-by: Ann <ann@example.com>',
      'Co-authored-by: Bob Smith <bob@example.com>',
      'Co-authored-by: Claude <noreply@anthropic.com>',
    ].join('\n');
    expect(parseCoAuthors(body)).toEqual([
      { name: 'Bob Smith', email: 'bob@example.com' },
      { name: 'Claude', email: 'noreply@anthropic.com' },
    ]);
  });

  it('matches the key case-insensitively', () => {
    const body = 'co-authored-by: A <a@x.io>\nCO-AUTHORED-BY: B <b@x.io>\nCo-Authored-By: C <c@x.io>';
    expect(parseCoAuthors(body).map((c) => c.name)).toEqual(['A', 'B', 'C']);
  });

  it('accepts a body that is only the trailer block, with CRLF and trailing blank lines', () => {
    expect(parseCoAuthors('Co-authored-by: A <a@x.io>\r\n\r\n')).toEqual([{ name: 'A', email: 'a@x.io' }]);
  });

  it('ignores trailers quoted in the message above the trailer block', () => {
    const body = [
      'Port the change from upstream, which said:',
      '',
      '    Co-authored-by: Claude <noreply@anthropic.com>',
      '',
      'Co-authored-by: Claude <noreply@anthropic.com>',
      'was dropped.',
      '',
      'Signed-off-by: Ann <ann@example.com>',
    ].join('\n');
    expect(parseCoAuthors(body)).toEqual([]);
  });

  it('does not treat a last paragraph with prose in it as a trailer block', () => {
    const body = 'Intro.\n\nCo-authored-by: Claude <noreply@anthropic.com>\nand then some prose.';
    expect(parseCoAuthors(body)).toEqual([]);
  });

  it('skips malformed values but keeps the well-formed ones', () => {
    const body = [
      'Co-authored-by: just a name',
      'Co-authored-by: <noreply@anthropic.com>',
      'Co-authored-by: Name <unclosed@example.com',
      'Co-authored-by:',
      'Co-authored-by: Good <good@example.com>',
    ].join('\n');
    expect(parseCoAuthors(body)).toEqual([{ name: 'Good', email: 'good@example.com' }]);
  });

  it('does not match other keys that contain the word', () => {
    expect(parseCoAuthors('X-Co-authored-by: A <a@x.io>\nCo-authored-byx: B <b@x.io>')).toEqual([]);
  });
});

describe('hasAgentCoAuthor', () => {
  it('is true when a co-author trailer names a known agent', () => {
    expect(hasAgentCoAuthor('Work.\n\nCo-authored-by: Claude <noreply@anthropic.com>')).toBe(true);
    expect(hasAgentCoAuthor('Co-authored-by: Cursor Agent <cursoragent@cursor.com>')).toBe(true);
  });

  it('is false for human or bot co-authors, quoted trailers and no trailers', () => {
    expect(hasAgentCoAuthor('Co-authored-by: Bob <bob@example.com>')).toBe(false);
    expect(hasAgentCoAuthor('Co-authored-by: dependabot[bot] <support@github.com>')).toBe(false);
    expect(hasAgentCoAuthor('Quoted:\n\n  Co-authored-by: Claude <noreply@anthropic.com>\n\nSigned-off-by: A <a@x.io>')).toBe(false);
    expect(hasAgentCoAuthor(null)).toBe(false);
  });
});
