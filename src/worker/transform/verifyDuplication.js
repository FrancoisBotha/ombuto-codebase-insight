import { classifyTokens, compatibleLanguages, DUPLICATION_VERSION } from '../../shared/duplication/contract.js';

// The parser registry uses c_sharp; the public contract uses csharp.
const languageId = language => language === 'c_sharp' ? 'csharp' : language;

/** Verify a candidate window, never its hash alone. Minimum group size is
 * enforced by the grouping consumer, since discovery windows are shorter. */
export function verifyCandidate(anchor, member) {
  const unavailable = { matchKind: 'unavailable', identifierMap: {}, literalChanges: [] };
  if (!anchor || !member || anchor.algorithmVersion !== DUPLICATION_VERSION || member.algorithmVersion !== DUPLICATION_VERSION ||
      !compatibleLanguages(languageId(anchor.language), languageId(member.language))) return unavailable;
  const valid = c => Number.isInteger(c.startToken) && c.startToken >= 0 && Number.isInteger(c.endToken) &&
    c.endToken > c.startToken && Array.isArray(c.tokens) && c.tokens.length === c.endToken - c.startToken &&
    c.tokens.every((t, i) => t != null && t.tokenIndex === c.startToken + i && Number.isInteger(t.startOffset) && t.startOffset >= 0 &&
      Number.isInteger(t.endOffset) && t.endOffset > t.startOffset && typeof t.syntaxContext === 'string' &&
      (i === 0 || t.startOffset >= c.tokens[i - 1].endOffset));
  if (!valid(anchor) || !valid(member)) return unavailable;
  const classification = classifyTokens(anchor.tokens, member.tokens);
  const matchKind = classification !== 'unavailable' && anchor.tokens.length === member.tokens.length &&
    anchor.tokens.some((t, i) => t.syntaxContext !== member.tokens[i].syntaxContext) ? 'different' : classification;
  const identifierMap = Object.create(null); const literalChanges = [];
  if (!['different', 'unavailable'].includes(matchKind)) {
    anchor.tokens.forEach((a, i) => {
      const b = member.tokens[i];
      if (a.kind === 'identifier') identifierMap[a.text] = b.text;
      if (a.kind === 'literal' && a.text !== b.text) literalChanges.push({ anchorToken: a.tokenIndex, memberToken: b.tokenIndex, before: a.text, after: b.text });
    });
  }
  const range = c => ({ path: c.path, blobSha: c.blobSha, startToken: c.startToken, endToken: c.endToken,
    startOffset: c.tokens[0].startOffset, endOffset: c.tokens.at(-1).endOffset,
    startLine: c.tokens[0].startLine, endLine: c.tokens.at(-1).endLine });
  return { algorithmVersion: DUPLICATION_VERSION, matchKind, sharedTokens: anchor.tokens.length,
    anchor: range(anchor), member: range(member), identifierMap, literalChanges };
}

/** Blob-owned evidence is immutable across paths. Reject a path's language
 * when it differs from the grammar used to parse the stored blob. */
export function createEvidenceStore(db) {
  const remove = db.prepare('DELETE FROM raw_duplication_token WHERE blob_sha = ?');
  const insert = db.prepare(`INSERT INTO raw_duplication_token
    (blob_sha, algorithm_version, token_index, kind, text, start_offset, end_offset, start_line, end_line)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertSyntax = db.prepare('INSERT INTO raw_duplication_syntax (blob_sha, algorithm_version, token_index, context) VALUES (?, ?, ?, ?)');
  const read = db.prepare(`SELECT t.token_index AS tokenIndex, kind, text, start_offset AS startOffset,
    end_offset AS endOffset, start_line AS startLine, end_line AS endLine, s.context AS syntaxContext FROM raw_duplication_token t
    JOIN raw_duplication_syntax s USING (blob_sha, algorithm_version, token_index)
    WHERE t.blob_sha = ? AND t.algorithm_version = ? AND t.token_index >= ? AND t.token_index < ? ORDER BY t.token_index`);
  const blob = db.prepare(`SELECT language, parse_status FROM raw_blob b
    JOIN raw_blob_content c USING (blob_sha) WHERE b.blob_sha = ? AND length(c.content) > 0`);
  return {
    write: db.transaction((sha, parsed) => {
      remove.run(sha);
      const tokens = parsed.status === 'parsed' ? parsed.duplicationTokens ?? [] : [];
      for (const t of tokens) {
        insert.run(sha, DUPLICATION_VERSION, t.tokenIndex, t.kind, t.text, t.startOffset, t.endOffset, t.startLine, t.endLine);
        insertSyntax.run(sha, DUPLICATION_VERSION, t.tokenIndex, t.syntaxContext);
      }
      return tokens.length * 2;
    }),
    read(candidate) {
      const stored = blob.get(candidate.blobSha);
      const available = stored?.parse_status === 'parsed' && compatibleLanguages(languageId(stored.language), languageId(candidate.language)) &&
        candidate.algorithmVersion === DUPLICATION_VERSION && Number.isInteger(candidate.startToken) && Number.isInteger(candidate.endToken);
      return { ...candidate, tokens: available ? read.all(candidate.blobSha, DUPLICATION_VERSION, candidate.startToken, candidate.endToken) : null };
    },
  };
}
