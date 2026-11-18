// Pure parser for `git blame --porcelain` output (FR-024). No I/O, no git.
//
// Porcelain output is, per line of the final file:
//   <sha> SP <orig_line> SP <final_line> [SP <lines_in_group>]   header
//   <key> SP <value>                                            metadata, only the first
//                                                               time a commit appears
//   filename SP <path>
//   TAB <line content>                                          the line itself
// Lines come in final-line order. Only the header's sha and final line number
// matter here: they are folded into contiguous ranges, and adjacent lines from
// the same commit merge into one range. Content lines always start with a TAB,
// so content that looks like a header is never mistaken for one.

const HEADER_RE = /^([0-9a-f]{40}|[0-9a-f]{64}) (\d+) (\d+)(?: (\d+))?$/;

/**
 * Turns `git blame --porcelain` output into contiguous line ranges.
 *
 * @param {string|Buffer} output
 * @returns {Array<{startLine: number, lineCount: number, commitSha: string}>}
 * @throws {Error} on a content line with no preceding header (malformed output)
 */
export function parseBlamePorcelain(output) {
  const text = Buffer.isBuffer(output) ? output.toString('utf8') : String(output ?? '');
  const ranges = [];
  let sha = null;
  let finalLine = 0;
  let pending = false; // a header has been read whose content line is still to come

  for (const raw of text.split('\n')) {
    if (raw.startsWith('\t')) {
      if (!pending) throw new Error('blame porcelain: content line without a header');
      pending = false;
      const last = ranges[ranges.length - 1];
      if (last && last.commitSha === sha && last.startLine + last.lineCount === finalLine) last.lineCount++;
      else ranges.push({ startLine: finalLine, lineCount: 1, commitSha: sha });
      continue;
    }
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const m = HEADER_RE.exec(line);
    if (m) {
      sha = m[1];
      finalLine = Number(m[3]);
      pending = true;
    }
    // Anything else is commit metadata (author, summary, previous, boundary,
    // filename) or the trailing empty line.
  }
  return ranges;
}
