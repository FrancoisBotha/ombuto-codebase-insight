import { COMMENT_TYPE_RE, IDENTIFIER_TYPE_RE, LITERAL_TYPE_RE, fingerprintTokens } from './fingerprints.js';
import { DUPLICATION_VERSION } from '../../shared/duplication/contract.js';

// Literal containers with executable children must be traversed. Cache this
// bottom-up so nested interpolation is linear in tree size.
export function extractSourceTokens(root) {
  const tokens = [];
  const executable = new Set();
  function mark(node) {
    let found = /interpolation|substitution/.test(node.type);
    for (const child of node.children) found = mark(child) || found;
    if (found) executable.add(node.id);
    return found;
  }
  mark(root);
  function visit(node, inLiteral = false, context = []) {
    if (node.isNamed && COMMENT_TYPE_RE.test(node.type)) return;
    const interpolation = /interpolation|substitution/.test(node.type);
    const literal = !interpolation && (LITERAL_TYPE_RE.test(node.type) || inLiteral);
    if ((literal && !executable.has(node.id)) || node.childCount === 0) {
      if (node.endIndex <= node.startIndex || (!literal && !node.text.trim())) return;
      const kind = literal ? 'literal' : node.isNamed && IDENTIFIER_TYPE_RE.test(node.type) ? 'identifier' : 'syntax';
      tokens.push({ tokenIndex: tokens.length, kind, text: node.text, syntaxContext: JSON.stringify(context),
        startOffset: node.startIndex, endOffset: node.endIndex,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + (node.endPosition.column === 0 ? 0 : 1) });
      return;
    }
    const childContext = node.isNamed ? [...context, node.type] : context;
    for (const child of node.children) visit(child, literal, childContext);
  }
  visit(root);
  return tokens;
}

export function sourceFingerprints(tokens) {
  const normalized = tokens.map(t => ({ ...t, token: t.kind === 'identifier' ? '$id' : t.kind === 'literal' ? '$lit' : t.text }));
  return fingerprintTokens(normalized).map(f => ({ ...f, algorithmVersion: DUPLICATION_VERSION }));
}
