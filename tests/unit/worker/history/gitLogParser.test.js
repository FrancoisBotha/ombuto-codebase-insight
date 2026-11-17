// Streaming parser for `git log --raw --numstat -M --format=<GIT_LOG_FORMAT>`
// (FR-018, NFR-008). The parser takes one line at a time and hands back each
// commit as soon as the next one starts, so it never holds more than one
// commit in memory. Fed with literal git output here; the stage test runs it
// against real git.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  GIT_LOG_FORMAT,
  createGitLogParser,
  parseGitLogLines,
  parseNumstatLine,
  parseRawLine,
  splitRenamePath,
  unquoteGitPath,
  readLinesSync,
} from '../../../../src/worker/history/gitLogParser.js';

const RS = '\x1e';
const US = '\x1f';
const GS = '\x1d';

const SHA1 = '1'.repeat(40);
const SHA2 = '2'.repeat(40);
const SHA3 = '3'.repeat(40);
const SHA4 = '4'.repeat(40);

/** One commit's header line in GIT_LOG_FORMAT. */
function header({ sha, parents = '', an = 'Ann', ae = 'ann@example.com', at = 1_700_000_000, cn = an, ce = ae, ct = at, subject = 'subject' }) {
  return `${RS}${[sha, parents, an, ae, at, cn, ce, ct, subject].join(US)}`;
}

/** Builds the literal lines git prints for one commit. */
function commitLines(h, { body = [], raw = [], numstat = [] } = {}) {
  const lines = [header(h), ...body, GS];
  if (raw.length || numstat.length) lines.push('', ...raw, ...numstat);
  return lines;
}

describe('gitLogParser · format', () => {
  it('asks git for sha, parents, author, committer, unix times, subject and body with record markers', () => {
    expect(GIT_LOG_FORMAT.startsWith('--format=')).toBe(true);
    for (const token of ['%H', '%P', '%an', '%ae', '%at', '%cn', '%ce', '%ct', '%s', '%b', '%x1e', '%x1f', '%x1d']) {
      expect(GIT_LOG_FORMAT).toContain(token);
    }
  });
});

describe('gitLogParser · splitRenamePath', () => {
  it('returns a plain path unchanged with no old path', () => {
    expect(splitRenamePath('src/app.js')).toEqual({ path: 'src/app.js', oldPath: null });
  });

  it('expands the brace form src/{a => b}/x.js', () => {
    expect(splitRenamePath('src/{a => b}/x.js')).toEqual({ path: 'src/b/x.js', oldPath: 'src/a/x.js' });
  });

  it('expands brace forms with an empty side without doubling slashes', () => {
    expect(splitRenamePath('src/{ => sub}/x.js')).toEqual({ path: 'src/sub/x.js', oldPath: 'src/x.js' });
    expect(splitRenamePath('src/{sub => }/x.js')).toEqual({ path: 'src/x.js', oldPath: 'src/sub/x.js' });
  });

  it('expands braces at the start or end of the path', () => {
    expect(splitRenamePath('{old.js => new.js}')).toEqual({ path: 'new.js', oldPath: 'old.js' });
    expect(splitRenamePath('{lib => src}/util.js')).toEqual({ path: 'src/util.js', oldPath: 'lib/util.js' });
    expect(splitRenamePath('docs/{a.md => b.md}')).toEqual({ path: 'docs/b.md', oldPath: 'docs/a.md' });
  });

  it('splits the whole-path form old => new', () => {
    expect(splitRenamePath('a/old.js => b/new.js')).toEqual({ path: 'b/new.js', oldPath: 'a/old.js' });
  });
});

describe('gitLogParser · unquoteGitPath', () => {
  it('leaves unquoted paths alone', () => {
    expect(unquoteGitPath('src/app.js')).toBe('src/app.js');
  });

  it('decodes C-quoted paths with escapes and octal UTF-8 bytes', () => {
    expect(unquoteGitPath('"a\\tb.txt"')).toBe('a\tb.txt');
    expect(unquoteGitPath('"say \\"hi\\".txt"')).toBe('say "hi".txt');
    expect(unquoteGitPath('"back\\\\slash"')).toBe('back\\slash');
    expect(unquoteGitPath('"caf\\303\\251.js"')).toBe('café.js');
  });
});

describe('gitLogParser · parseNumstatLine', () => {
  it('parses added and deleted counts for a normal file', () => {
    expect(parseNumstatLine('12\t3\tsrc/app.js')).toEqual({ linesAdded: 12, linesDeleted: 3, path: 'src/app.js', oldPath: null });
  });

  it('returns null counts for binary files (- entries)', () => {
    expect(parseNumstatLine('-\t-\tassets/logo.png')).toEqual({ linesAdded: null, linesDeleted: null, path: 'assets/logo.png', oldPath: null });
  });

  it('parses renames in brace form', () => {
    expect(parseNumstatLine('1\t0\tsrc/{a => b}/x.js')).toEqual({ linesAdded: 1, linesDeleted: 0, path: 'src/b/x.js', oldPath: 'src/a/x.js' });
  });

  it('returns null for lines that are not numstat', () => {
    expect(parseNumstatLine('')).toBeNull();
    expect(parseNumstatLine(':100644 100644 abc def M\tx')).toBeNull();
    expect(parseNumstatLine('hello world')).toBeNull();
  });
});

describe('gitLogParser · parseRawLine', () => {
  it('parses added, modified and deleted entries', () => {
    expect(parseRawLine(':000000 100644 0000000 bdc955b A\tb.bin')).toEqual({ changeType: 'A', path: 'b.bin', oldPath: null });
    expect(parseRawLine(':100644 100644 bdc955b 8835708 M\tsrc/x.js')).toEqual({ changeType: 'M', path: 'src/x.js', oldPath: null });
    expect(parseRawLine(':100644 000000 8835708 0000000 D\tb.bin')).toEqual({ changeType: 'D', path: 'b.bin', oldPath: null });
  });

  it('parses renames and copies with their score, old path first', () => {
    expect(parseRawLine(':100644 100644 b77b4eb 04ec35a R066\tsrc/a/x.js\tsrc/b/x.js')).toEqual({
      changeType: 'R',
      path: 'src/b/x.js',
      oldPath: 'src/a/x.js',
    });
    expect(parseRawLine(':100644 100644 b77b4eb b77b4eb C100\ta.js\tcopy.js')).toEqual({ changeType: 'C', path: 'copy.js', oldPath: 'a.js' });
  });

  it('maps a type change to M', () => {
    expect(parseRawLine(':100644 120000 abc def T\tlink')).toEqual({ changeType: 'M', path: 'link', oldPath: null });
  });

  it('returns null for lines that are not raw diff lines', () => {
    expect(parseRawLine('1\t2\tx')).toBeNull();
  });
});

describe('gitLogParser · commits', () => {
  it('parses a normal commit: header fields, parents, files with change type and counts', () => {
    const lines = commitLines(
      { sha: SHA2, parents: SHA1, an: 'Ann', ae: 'ann@example.com', at: 1_700_000_100, cn: 'Cid', ce: 'cid@example.com', ct: 1_700_000_200, subject: 'Add the app' },
      {
        raw: [':000000 100644 0000000 bdc955b A\tsrc/app.js', ':100644 100644 aaaaaaa bbbbbbb M\tREADME.md'],
        numstat: ['10\t0\tsrc/app.js', '2\t1\tREADME.md'],
      },
    );
    const [c] = parseGitLogLines(lines);
    expect(c).toEqual({
      sha: SHA2,
      parentShas: SHA1,
      authorName: 'Ann',
      authorEmail: 'ann@example.com',
      authoredAt: 1_700_000_100,
      committerName: 'Cid',
      committerEmail: 'cid@example.com',
      committedAt: 1_700_000_200,
      subject: 'Add the app',
      body: null,
      files: [
        { path: 'src/app.js', oldPath: null, changeType: 'A', linesAdded: 10, linesDeleted: 0 },
        { path: 'README.md', oldPath: null, changeType: 'M', linesAdded: 2, linesDeleted: 1 },
      ],
    });
  });

  it('keeps binary entries with NULL line counts', () => {
    const lines = commitLines({ sha: SHA1 }, { raw: [':000000 100644 0000000 bdc955b A\tlogo.png'], numstat: ['-\t-\tlogo.png'] });
    const [c] = parseGitLogLines(lines);
    expect(c.files).toEqual([{ path: 'logo.png', oldPath: null, changeType: 'A', linesAdded: null, linesDeleted: null }]);
  });

  it('sets old_path on renames, including brace-form numstat paths', () => {
    const lines = commitLines(
      { sha: SHA2, parents: SHA1 },
      {
        raw: [':100644 100644 b77b4eb 04ec35a R066\tsrc/a/x.js\tsrc/b/x.js', ':100644 100644 1111111 1111111 R100\told.js\tnew.js'],
        numstat: ['1\t0\tsrc/{a => b}/x.js', '0\t0\told.js => new.js'],
      },
    );
    const [c] = parseGitLogLines(lines);
    expect(c.files).toEqual([
      { path: 'src/b/x.js', oldPath: 'src/a/x.js', changeType: 'R', linesAdded: 1, linesDeleted: 0 },
      { path: 'new.js', oldPath: 'old.js', changeType: 'R', linesAdded: 0, linesDeleted: 0 },
    ]);
  });

  it('falls back to numstat alone when no raw line is present (rename brace form gives R, others M)', () => {
    const lines = commitLines({ sha: SHA2, parents: SHA1 }, { numstat: ['3\t1\tsrc/{a => b}/x.js', '2\t2\ty.js'] });
    const [c] = parseGitLogLines(lines);
    expect(c.files).toEqual([
      { path: 'src/b/x.js', oldPath: 'src/a/x.js', changeType: 'R', linesAdded: 3, linesDeleted: 1 },
      { path: 'y.js', oldPath: null, changeType: 'M', linesAdded: 2, linesDeleted: 2 },
    ]);
  });

  it('parses merge commits with space-separated parents and no files', () => {
    const lines = [
      ...commitLines({ sha: SHA4, parents: `${SHA2} ${SHA3}`, subject: "Merge branch 'feature'" }),
      ...commitLines({ sha: SHA3, parents: SHA1 }, { raw: [':100644 100644 a b M\tf.js'], numstat: ['1\t1\tf.js'] }),
    ];
    const [merge, side] = parseGitLogLines(lines);
    expect(merge.sha).toBe(SHA4);
    expect(merge.parentShas).toBe(`${SHA2} ${SHA3}`);
    expect(merge.parentShas.split(' ')).toHaveLength(2);
    expect(merge.files).toEqual([]);
    expect(merge.subject).toBe("Merge branch 'feature'");
    expect(side.files).toHaveLength(1);
  });

  it('gives root commits an empty parent list', () => {
    const [c] = parseGitLogLines(commitLines({ sha: SHA1, parents: '' }));
    expect(c.parentShas).toBe('');
  });

  it('keeps multi-line bodies, including blank lines and lines that look like numstat', () => {
    const lines = commitLines(
      { sha: SHA1, subject: 'Fix the thing' },
      {
        body: ['First paragraph line one', 'line two', '', '3\t4\tnot/a/file.js', ':100644 not raw either', 'Signed-off-by: Ann <ann@example.com>', ''],
        raw: [':000000 100644 0000000 abc A\treal.js'],
        numstat: ['5\t0\treal.js'],
      },
    );
    const [c] = parseGitLogLines(lines);
    expect(c.subject).toBe('Fix the thing');
    expect(c.body).toBe(
      'First paragraph line one\nline two\n\n3\t4\tnot/a/file.js\n:100644 not raw either\nSigned-off-by: Ann <ann@example.com>',
    );
    expect(c.files).toEqual([{ path: 'real.js', oldPath: null, changeType: 'A', linesAdded: 5, linesDeleted: 0 }]);
  });

  it('keeps unicode subjects and author names, and subjects containing tabs', () => {
    const [c] = parseGitLogLines(commitLines({ sha: SHA1, an: 'Zoë Ünal', subject: 'Ajout\tde café' }));
    expect(c.authorName).toBe('Zoë Ünal');
    expect(c.subject).toBe('Ajout\tde café');
  });

  it('streams: each commit is emitted when the next header arrives, the last on end()', () => {
    const seen = [];
    const parser = createGitLogParser((c) => seen.push(c.sha));
    for (const line of commitLines({ sha: SHA2, parents: SHA1 }, { raw: [':100644 100644 a b M\tf'], numstat: ['1\t0\tf'] })) parser.push(line);
    expect(seen).toEqual([]);
    for (const line of commitLines({ sha: SHA1 })) parser.push(line);
    expect(seen).toEqual([SHA2]);
    parser.end();
    expect(seen).toEqual([SHA2, SHA1]);
    expect(parser.count).toBe(2);
  });

  it('tolerates CRLF line endings and empty input', () => {
    expect(parseGitLogLines([])).toEqual([]);
    const lines = commitLines({ sha: SHA1, subject: 'crlf' }, { raw: [':000000 100644 0 a A\tx.js'], numstat: ['1\t0\tx.js'] }).map((l) => `${l}\r`);
    const [c] = parseGitLogLines(lines);
    expect(c.subject).toBe('crlf');
    expect(c.files).toEqual([{ path: 'x.js', oldPath: null, changeType: 'A', linesAdded: 1, linesDeleted: 0 }]);
  });

  it('throws on a malformed header so a broken stream is not silently half-read', () => {
    expect(() => parseGitLogLines([`${RS}not${US}enough`, GS])).toThrow(/malformed/i);
  });
});

describe('gitLogParser · readLinesSync', () => {
  let dir;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('reads a file line by line in small chunks, splitting lines and multi-byte characters across chunk boundaries', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-lines-'));
    const file = path.join(dir, 'out.txt');
    const lines = ['alpha', '', 'café ☕ ünïcödé', 'x'.repeat(50), 'last'];
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    const got = [];
    const n = readLinesSync(file, (l) => got.push(l), { chunkBytes: 3 });
    expect(got).toEqual(lines);
    expect(n).toBe(lines.length);
  });

  it('emits a final line without a trailing newline', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-lines-'));
    const file = path.join(dir, 'out.txt');
    fs.writeFileSync(file, 'a\nb');
    const got = [];
    readLinesSync(file, (l) => got.push(l), { chunkBytes: 1 });
    expect(got).toEqual(['a', 'b']);
  });
});
