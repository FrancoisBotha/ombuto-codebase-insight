// Streaming parser for `git log --raw --numstat -M --format=<GIT_LOG_FORMAT>`
// (FR-018, NFR-008). Fed one line at a time; it holds only the commit being
// read and hands each commit to `onCommit` as soon as the next one starts.
//
// Per commit git prints:
//   RS sha US parents US an US ae US at US cn US ce US ct US subject   (header)
//   body lines ...                                                    (%b, may be empty)
//   GS                                                                (end of message)
//   <blank line>
//   :<mode> <mode> <sha> <sha> <status>\t<path>[\t<path>]             (--raw, one per file)
//   <added>\t<deleted>\t<path>                                        (--numstat, one per file)
// RS/US/GS are the ASCII record/unit/group separators, which never appear in
// normal commit text, so a body line can't be mistaken for a header or a file
// line. Merge commits print no file lines (git log shows no merge diff by default).
//
// --raw gives the change type (A/M/D/R/C) and unambiguous old/new paths;
// --numstat gives the line counts (`-` for binary) with renames in the
// `pre/{old => new}/post` brace form. The two are joined per commit by path.
import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

const RS = '\x1e';
const US = '\x1f';
const GS = '\x1d';

/** The `--format` argument the parser expects. */
export const GIT_LOG_FORMAT = '--format=%x1e%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%cn%x1f%ce%x1f%ct%x1f%s%n%b%x1d';

const HEADER_FIELDS = 9;
const NUMSTAT_RE = /^(\d+|-)\t(\d+|-)\t(.*)$/;
const RAW_RE = /^:\d+ \d+ [0-9a-f]+\.{0,3} [0-9a-f]+\.{0,3} ([A-Z])(\d*)\t(.*)$/;
const SIMPLE_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 };

/**
 * Decodes a path git printed C-quoted (`"caf\303\251.js"`) because it holds
 * non-ASCII bytes, control characters, quotes or backslashes. Unquoted paths
 * come back unchanged.
 *
 * @param {string} text
 * @returns {string}
 */
export function unquoteGitPath(text) {
  if (text.length < 2 || text[0] !== '"' || text[text.length - 1] !== '"') return text;
  const bytes = [];
  const inner = text.slice(1, -1);
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch !== '\\') {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
      continue;
    }
    const next = inner[i + 1];
    if (/[0-7]/.test(next ?? '')) {
      const oct = inner.slice(i + 1, i + 4);
      bytes.push(Number.parseInt(oct, 8));
      i += 3;
    } else if (next in SIMPLE_ESCAPES) {
      bytes.push(SIMPLE_ESCAPES[next]);
      i += 1;
    } else {
      bytes.push(92);
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

const joinPath = (pre, mid, post) => `${pre}${mid}${post}`.replace(/\/{2,}/g, '/');

/**
 * Splits a numstat path field into new and old path. Handles the brace form
 * `src/{a => b}/x.js` (either side may be empty) and the whole-path form
 * `old => new`. A plain path has `oldPath: null`.
 *
 * @param {string} field
 * @returns {{path: string, oldPath: string|null}}
 */
export function splitRenamePath(field) {
  const open = field.indexOf('{');
  const arrow = field.indexOf(' => ', open + 1);
  const close = arrow === -1 ? -1 : field.indexOf('}', arrow);
  if (open !== -1 && arrow !== -1 && close !== -1) {
    const pre = field.slice(0, open);
    const oldMid = field.slice(open + 1, arrow);
    const newMid = field.slice(arrow + 4, close);
    const post = field.slice(close + 1);
    return { path: joinPath(pre, newMid, post), oldPath: joinPath(pre, oldMid, post) };
  }
  const plainArrow = field.indexOf(' => ');
  if (plainArrow !== -1) {
    return { path: unquoteGitPath(field.slice(plainArrow + 4)), oldPath: unquoteGitPath(field.slice(0, plainArrow)) };
  }
  return { path: unquoteGitPath(field), oldPath: null };
}

/**
 * Parses one `--numstat` line. Binary files (`-\t-\t`) get null counts.
 *
 * @param {string} line
 * @returns {{linesAdded: number|null, linesDeleted: number|null, path: string, oldPath: string|null}|null}
 */
export function parseNumstatLine(line) {
  const m = NUMSTAT_RE.exec(line);
  if (!m) return null;
  const count = (t) => (t === '-' ? null : Number.parseInt(t, 10));
  return { linesAdded: count(m[1]), linesDeleted: count(m[2]), ...splitRenamePath(m[3]) };
}

/**
 * Parses one `--raw` line. Renames and copies carry `old\tnew`; type changes
 * (T) and other statuses count as modifications (M).
 *
 * @param {string} line
 * @returns {{changeType: 'A'|'M'|'D'|'R'|'C', path: string, oldPath: string|null}|null}
 */
export function parseRawLine(line) {
  const m = RAW_RE.exec(line);
  if (!m) return null;
  const status = m[1];
  const paths = m[3].split('\t').map(unquoteGitPath);
  if ((status === 'R' || status === 'C') && paths.length >= 2) {
    return { changeType: status, path: paths[1], oldPath: paths[0] };
  }
  const changeType = status === 'A' || status === 'D' ? status : 'M';
  return { changeType, path: paths[paths.length - 1], oldPath: null };
}

function joinFiles(raw, numstat) {
  if (raw.length === 0) {
    return numstat.map((n) => ({
      path: n.path,
      oldPath: n.oldPath,
      changeType: n.oldPath ? 'R' : 'M',
      linesAdded: n.linesAdded,
      linesDeleted: n.linesDeleted,
    }));
  }
  const byPath = new Map(numstat.map((n) => [n.path, n]));
  return raw.map((r, i) => {
    const n = byPath.get(r.path) ?? numstat[i] ?? null;
    return {
      path: r.path,
      oldPath: r.oldPath,
      changeType: r.changeType,
      linesAdded: n ? n.linesAdded : null,
      linesDeleted: n ? n.linesDeleted : null,
    };
  });
}

function parseHeader(line) {
  const fields = line.slice(1).split(US);
  if (fields.length < HEADER_FIELDS) {
    throw new Error(`extract_history: malformed git log header: ${JSON.stringify(line.slice(0, 200))}`);
  }
  // A subject holding a US byte would split further; rejoin the tail.
  const [sha, parents, an, ae, at, cn, ce, ct, ...subject] = fields;
  const authoredAt = Number.parseInt(at, 10);
  const committedAt = Number.parseInt(ct, 10);
  if (!/^[0-9a-f]{40,64}$/.test(sha) || !Number.isFinite(authoredAt) || !Number.isFinite(committedAt)) {
    throw new Error(`extract_history: malformed git log header: ${JSON.stringify(line.slice(0, 200))}`);
  }
  return {
    sha,
    parentShas: parents.trim(),
    authorName: an,
    authorEmail: ae,
    authoredAt,
    committerName: cn,
    committerEmail: ce,
    committedAt,
    subject: subject.join(US),
  };
}

/**
 * Creates a push parser. Call `push(line)` for each line (without its line
 * terminator), then `end()` once to flush the last commit.
 *
 * @param {(commit: object) => void} onCommit
 * @returns {{push: (line: string) => void, end: () => void, readonly count: number}}
 */
export function createGitLogParser(onCommit) {
  let current = null;
  let state = 'idle'; // idle | body | files
  let body = [];
  let raw = [];
  let numstat = [];
  let count = 0;

  const flush = () => {
    if (!current) return;
    const text = body.join('\n').replace(/\s+$/, '');
    const commit = { ...current, body: text === '' ? null : text, files: joinFiles(raw, numstat) };
    current = null;
    body = [];
    raw = [];
    numstat = [];
    count++;
    onCommit(commit);
  };

  return {
    push(input) {
      const line = input.endsWith('\r') ? input.slice(0, -1) : input;
      if (line.startsWith(RS)) {
        flush();
        current = parseHeader(line);
        state = 'body';
        return;
      }
      if (state === 'body') {
        const end = line.indexOf(GS);
        if (end === -1) {
          body.push(line);
        } else {
          if (end > 0) body.push(line.slice(0, end));
          state = 'files';
        }
        return;
      }
      if (state !== 'files' || line === '') return;
      if (line[0] === ':') {
        const r = parseRawLine(line);
        if (r) raw.push(r);
        return;
      }
      const n = parseNumstatLine(line);
      if (n) numstat.push(n);
    },
    end() {
      flush();
      state = 'idle';
    },
    get count() {
      return count;
    },
  };
}

/**
 * Convenience wrapper: parses an array of lines into commits.
 *
 * @param {string[]} lines
 * @returns {object[]}
 */
export function parseGitLogLines(lines) {
  const commits = [];
  const parser = createGitLogParser((c) => commits.push(c));
  for (const line of lines) parser.push(line);
  parser.end();
  return commits;
}

/**
 * Reads a UTF-8 text file synchronously in fixed-size chunks and calls
 * `onLine` for each line (without the `\n`), so memory stays bounded by the
 * chunk size plus the longest line. Multi-byte characters split across chunks
 * are decoded correctly.
 *
 * @param {string} file
 * @param {(line: string) => void} onLine
 * @param {{chunkBytes?: number}} [options]
 * @returns {number} lines read
 */
export function readLinesSync(file, onLine, { chunkBytes = 1024 * 1024 } = {}) {
  const fd = fs.openSync(file, 'r');
  const decoder = new StringDecoder('utf8');
  const buf = Buffer.alloc(Math.max(1, chunkBytes));
  let pending = '';
  let lines = 0;
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      pending += decoder.write(buf.subarray(0, n));
      let nl = pending.indexOf('\n');
      let start = 0;
      while (nl !== -1) {
        onLine(pending.slice(start, nl));
        lines++;
        start = nl + 1;
        nl = pending.indexOf('\n', start);
      }
      pending = pending.slice(start);
    }
    pending += decoder.end();
    if (pending !== '') {
      onLine(pending);
      lines++;
    }
  } finally {
    fs.closeSync(fd);
  }
  return lines;
}
