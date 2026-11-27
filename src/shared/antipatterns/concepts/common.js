// Grammar-neutral helpers shared by the concept adapters (epic 41 §3.2).
//
// Records carry names, kinds, line/offset spans and *normalised* expressions
// only. A normalised expression is the expression's tokens with comments and
// whitespace removed, quotes unified and outer parentheses dropped; nested
// function bodies are replaced by a short hash, and long expressions collapse
// to a hash, so equal expressions still compare equal without the record
// holding a copy of the code.

const MAX_NORMALISED = 200;

/** 32-bit FNV-1a of `s`, base 36. Stable across runs; not a security hash. */
export function shortHash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** 1-based line and offset range of a node. */
export function span(node) {
  return {
    startLine: node.startPosition.row + 1,
    endLine: node.endPosition.row + 1,
    start: node.startIndex,
    end: node.endIndex,
  };
}

/** The common head of every record: kind, language and where it sits. */
export function recordHead(kind, language, node) {
  return { kind, language, ...span(node), unresolved: [] };
}

export function namedChildrenOf(node) {
  const out = [];
  if (!node) return out;
  for (let i = 0; i < node.namedChildCount; i++) {
    const c = node.namedChild(i);
    if (c.type !== 'comment') out.push(c);
  }
  return out;
}

export function hasCommentWithin(node) {
  if (node.type === 'comment') return true;
  for (let i = 0; i < node.childCount; i++) if (hasCommentWithin(node.child(i))) return true;
  return false;
}

/** Comment nodes inside `node` (or `node` itself), in source order. */
export function commentsWithin(node, out = []) {
  if (node.type === 'comment') out.push(node);
  else for (let i = 0; i < node.childCount; i++) commentsWithin(node.child(i), out);
  return out;
}

/**
 * The distinct kinds of the given comment nodes, sorted: `block` for
 * `/* … *\/` and Ruby `=begin … =end`, `line` for the rest. Kinds only, never
 * the comment text (records hold no source text).
 */
export function commentKinds(nodes) {
  const kinds = new Set(nodes.map((c) => (/^(?:\/\*|=begin)/.test(c.text) ? 'block' : 'line')));
  return [...kinds].sort();
}

/** The span of the statements `first` … `last`, or null when there are none. */
export function spanOfRange(first, last) {
  if (!first || !last) return null;
  return {
    startLine: first.startPosition.row + 1,
    endLine: last.endPosition.row + 1,
    start: first.startIndex,
    end: last.endIndex,
  };
}

function joinTokens(tokens) {
  let s = '';
  for (const t of tokens) {
    if (s && /[\w$]$/.test(s) && /^[\w$]/.test(t)) s += ' ';
    s += t;
  }
  return s;
}

/**
 * Normalised text of an expression node, or null for a missing node.
 *
 * @param {object} node tree-sitter node
 * @param {{ functionTypes: Set<string>, parenTypes: Set<string>, quoteTokens: Set<string> }} grammar
 */
export function normalise(node, grammar) {
  if (!node) return null;
  let n = node;
  while (grammar.parenTypes.has(n.type)) {
    const inner = namedChildrenOf(n);
    if (inner.length !== 1) break;
    n = inner[0];
  }
  const s = joinTokens(collectTokens(n, grammar, []));
  return s.length > MAX_NORMALISED ? `#${shortHash(s)}` : s;
}

function collectTokens(n, grammar, out) {
  if (n.type === 'comment') return out;
  if (grammar.functionTypes.has(n.type)) {
    out.push(`ƒ${shortHash(joinTokens(collectTokens(n, { ...grammar, functionTypes: new Set() }, [])))}`);
    return out;
  }
  if (n.childCount === 0) {
    out.push(grammar.quoteTokens.has(n.type) ? '"' : n.text);
    return out;
  }
  for (let i = 0; i < n.childCount; i++) collectTokens(n.child(i), grammar, out);
  return out;
}

/** Deep-freezes plain records so cached results cannot be changed by a rule. */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
