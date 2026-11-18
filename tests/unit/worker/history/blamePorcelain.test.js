// `git blame --porcelain` parser (OWNHI-001, FR-024): pure function, fixed
// output in, contiguous (start_line, line_count, commit_sha) ranges out.
import { describe, it, expect } from 'vitest';
import { parseBlamePorcelain } from '../../../../src/worker/history/blamePorcelain.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const C = 'c'.repeat(40);

const meta = (who, extra = []) => [
  `author ${who}`,
  `author-mail <${who.toLowerCase()}@example.com>`,
  'author-time 1700000000',
  'author-tz +0000',
  `committer ${who}`,
  `committer-mail <${who.toLowerCase()}@example.com>`,
  'committer-time 1700000030',
  'committer-tz +0000',
  `summary Commit by ${who}`,
  ...extra,
];

// Lines 1-2 from A, 3 from B, 4-5 from A again (A's metadata not repeated),
// 6 from C. Content lines start with a TAB and may look like headers.
const OUTPUT = [
  `${A} 1 1 2`,
  ...meta('Ann', ['boundary']),
  'filename src/x.js',
  '\tconst a = 1;',
  `${A} 2 2`,
  `\t${B} 9 9 9`,
  `${B} 1 3 1`,
  ...meta('Bob', [`previous ${A} src/x.js`]),
  'filename src/x.js',
  '\texport const b = 2;',
  `${A} 3 4 2`,
  'filename src/x.js',
  '\t',
  `${A} 4 5`,
  '\t// end',
  `${C} 7 6 1`,
  ...meta('Cid'),
  'filename src/old name.js',
  '\tlast\r',
  '',
].join('\n');

describe('parseBlamePorcelain', () => {
  it('turns porcelain output into contiguous ranges, merging adjacent lines of the same commit', () => {
    expect(parseBlamePorcelain(OUTPUT)).toEqual([
      { startLine: 1, lineCount: 2, commitSha: A },
      { startLine: 3, lineCount: 1, commitSha: B },
      { startLine: 4, lineCount: 2, commitSha: A },
      { startLine: 6, lineCount: 1, commitSha: C },
    ]);
  });

  it('accepts a Buffer and CRLF line endings', () => {
    const crlf = OUTPUT.replace(/\n/g, '\r\n');
    expect(parseBlamePorcelain(Buffer.from(crlf))).toEqual(parseBlamePorcelain(OUTPUT));
  });

  it('merges a whole file blamed to one commit into a single range', () => {
    const out = [`${A} 1 1 3`, ...meta('Ann'), 'filename f', '\t1', `${A} 2 2`, '\t2', `${A} 3 3`, '\t3', ''].join('\n');
    expect(parseBlamePorcelain(out)).toEqual([{ startLine: 1, lineCount: 3, commitSha: A }]);
  });

  it('does not merge same-commit lines that are not adjacent in the final file', () => {
    // A gap (line 2 missing) must start a new range even for the same commit.
    const out = [`${A} 1 1 1`, ...meta('Ann'), 'filename f', '\t1', `${A} 5 3 1`, 'filename f', '\t3', ''].join('\n');
    expect(parseBlamePorcelain(out)).toEqual([
      { startLine: 1, lineCount: 1, commitSha: A },
      { startLine: 3, lineCount: 1, commitSha: A },
    ]);
  });

  it('returns no ranges for empty output', () => {
    expect(parseBlamePorcelain('')).toEqual([]);
    expect(parseBlamePorcelain(Buffer.alloc(0))).toEqual([]);
  });

  it('accepts sha-256 object names', () => {
    const s = 'd'.repeat(64);
    expect(parseBlamePorcelain([`${s} 1 1 1`, 'filename f', '\tx', ''].join('\n'))).toEqual([
      { startLine: 1, lineCount: 1, commitSha: s },
    ]);
  });

  it('throws on a content line with no preceding header', () => {
    expect(() => parseBlamePorcelain('\torphan\n')).toThrow(/porcelain/i);
  });
});
