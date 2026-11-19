// Ask graph (ASK-006): the prompt's numbered snippets and strict citation
// format, the lenient citation parser, and validation against
// raw_blob_content line counts.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { buildPrompt, SYSTEM_PROMPT } from '../../../../src/main/ai/askNodes/buildPrompt.js';
import { parseCitations, validateCitationList, formatCitation, CITATION_EXAMPLE } from '../../../../src/main/ai/citations.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';

const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
const lines = (n) => Array.from({ length: n }, (_, i) => `line${i + 1}();`).join('\n') + '\n';

const SNIPPETS = [
  { path: 'src/auth/session.js', blobSha: sha('src/auth/session.js'), startLine: 3, endLine: 12, text: 'export function createSession() {}' },
  { path: 'src/auth/login.js', blobSha: sha('src/auth/login.js'), startLine: 20, endLine: 25, text: 'refresh(token);' },
];

describe('ai/buildPrompt', () => {
  it('numbers each snippet with its path, short blob and line range, and includes its text', () => {
    const messages = buildPrompt({ question: 'Where are sessions created?', snippets: SNIPPETS });
    expect(messages[0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    const user = messages.at(-1);
    expect(user.role).toBe('user');
    expect(user.content).toContain(`[1] src/auth/session.js (blob ${SNIPPETS[0].blobSha.slice(0, 7)}) lines 3-12`);
    expect(user.content).toContain(`[2] src/auth/login.js (blob ${SNIPPETS[1].blobSha.slice(0, 7)}) lines 20-25`);
    expect(user.content).toContain('export function createSession() {}');
    expect(user.content).toContain('Where are sessions created?');
  });

  it('asks for citations in one strict format', () => {
    const [system] = buildPrompt({ question: 'q', snippets: SNIPPETS });
    expect(CITATION_EXAMPLE).toBe('[src/auth/session.js:3-12]');
    expect(system.content).toContain('[path:start-end]');
    expect(formatCitation({ path: 'a/b.js', startLine: 4, endLine: 9 })).toBe('[a/b.js:4-9]');
  });

  it('says so when no snippets were found', () => {
    const user = buildPrompt({ question: 'q', snippets: [] }).at(-1);
    expect(user.content).toMatch(/no snippets/i);
  });
});

describe('ai/citations parseCitations (lenient)', () => {
  const one = (text, snippets) => parseCitations(text, snippets).map(({ path, startLine, endLine }) => ({ path, startLine, endLine }));

  it('parses the strict format', () => {
    expect(one('Sessions are made in [src/auth/session.js:3-12].')).toEqual([{ path: 'src/auth/session.js', startLine: 3, endLine: 12 }]);
  });

  it.each([
    ['[src/auth/session.js:3]', 3, 3],
    ['[src/auth/session.js:L3-L12]', 3, 12],
    ['[src/auth/session.js#L3-L12]', 3, 12],
    ['(src/auth/session.js:3-12)', 3, 12],
    ['`src/auth/session.js:3-12`', 3, 12],
    ['[`src/auth/session.js`:3-12]', 3, 12],
    ['src/auth/session.js lines 3-12', 3, 12],
    ['src/auth/session.js (lines 3–12)', 3, 12],
    ['src/auth/session.js, line 7', 7, 7],
    ['[src/auth/session.js:3 to 12]', 3, 12],
    ['[src/auth/session.js:12-3]', 3, 12],
    ['[src\\auth\\session.js:3-12]', 3, 12],
    ['[./src/auth/session.js:3-12]', 3, 12],
  ])('accepts %s', (text, startLine, endLine) => {
    expect(one(text)).toEqual([{ path: 'src/auth/session.js', startLine, endLine }]);
  });

  it('accepts files without an extension in brackets', () => {
    expect(one('see [Makefile:1-4]')).toEqual([{ path: 'Makefile', startLine: 1, endLine: 4 }]);
  });

  it('resolves snippet-number citations to the snippet', () => {
    expect(one('As shown in [1] and [S2]', SNIPPETS)).toEqual([
      { path: 'src/auth/session.js', startLine: 3, endLine: 12 },
      { path: 'src/auth/login.js', startLine: 20, endLine: 25 },
    ]);
    expect(one('see [1:4-6]', SNIPPETS)).toEqual([{ path: 'src/auth/session.js', startLine: 4, endLine: 6 }]);
    expect(one('see [7]', SNIPPETS)).toEqual([]);
  });

  it('finds several citations in one bracket, in order, without duplicates', () => {
    expect(one('[src/a.js:1-2, src/b.js:5] and again [src/a.js:1-2]')).toEqual([
      { path: 'src/a.js', startLine: 1, endLine: 2 },
      { path: 'src/b.js', startLine: 5, endLine: 5 },
    ]);
  });

  it('ignores text that is not a citation', () => {
    expect(one('Node.js 24 is used; version 1.2.3; ratio 3:4; see https://example.com.')).toEqual([]);
    expect(one('')).toEqual([]);
    expect(one(undefined)).toEqual([]);
  });

  it('numbers citations by first appearance', () => {
    expect(parseCitations('[src/b.js:1] [src/a.js:2]').map((c) => c.ordinal)).toEqual([1, 2]);
  });
});

describe('ai/citations validateCitationList', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'src/auth/session.js', content: lines(52) },
        { path: 'src/auth/login.js', content: lines(60) },
        { path: 'empty.txt', content: '' },
      ],
    });
  });
  afterEach(() => t.cleanup());

  const check = (text) => validateCitationList(t.db, { commitSha: COMMIT_A, citations: parseCitations(text, SNIPPETS), snippets: SNIPPETS });

  it('marks citations inside the blob as valid and attaches the blob', () => {
    const [c] = check('[src/auth/session.js:3-12]');
    expect(c).toMatchObject({ path: 'src/auth/session.js', blobSha: sha('src/auth/session.js'), startLine: 3, endLine: 12, isValid: true });
  });

  it('accepts the last line and rejects lines past the end (fabricated)', () => {
    expect(check('[src/auth/session.js:50-52]')[0].isValid).toBe(true);
    const [bad] = check('[src/auth/session.js:50-53]');
    expect(bad).toMatchObject({ isValid: false, blobSha: sha('src/auth/session.js') });
    expect(check('[src/auth/session.js:0-2]')[0].isValid).toBe(false);
    expect(check('[empty.txt:1]')[0].isValid).toBe(false);
  });

  it('resolves a bare file name to the unique path that ends with it', () => {
    const [c] = check('[session.js:3-4]');
    expect(c).toMatchObject({ path: 'src/auth/session.js', isValid: true });
  });

  it('keeps a citation of a path that is not in the commit, as invalid with no blob', () => {
    const [c] = check('[src/nope.js:1-2]');
    expect(c).toMatchObject({ path: 'src/nope.js', blobSha: null, isValid: false });
  });
});
