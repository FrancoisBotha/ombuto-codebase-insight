// Grammar-neutral pieces of the security matcher's per-family helpers
// (XLAP-031, epic 41 §3.2). The JS-family, Python and Ruby adapters build their
// `security` helpers (call target, arguments, literal kinds, scope) from these;
// src/shared/security/matcher.js uses the same pieces for the families that have
// no concept adapter (Go, Rust, Java, C#). Nothing here knows a grammar's node
// types beyond the union the matcher has always matched on.

/** Type or callee text without generic arguments (`List<int>` → `List`). */
export function withoutTypeArguments(text) {
  let out = text;
  for (let prev = ''; prev !== out;) {
    prev = out;
    out = out.replace(/<[^<>]*>/g, '');
  }
  return out;
}

/** Receiver / callee text without whitespace and with `?.` read as `.`. */
export function normaliseText(text) {
  return text.replace(/\s+/g, '').replace(/\?\./g, '.');
}

export function stripQuotes(text) {
  return text.replace(/^(['"`])(.*)\1$/s, '$2');
}

/** The nearest ancestor of `node` whose type is in `types`, or null. */
export function enclosingOfType(node, types) {
  for (let n = node.parent; n; n = n.parent) if (types.has(n.type)) return n;
  return null;
}

/** A call's argument expressions with comments dropped. */
export function plainArguments(argsNode) {
  if (!argsNode) return [];
  return argsNode.namedChildren.filter((a) => a.type !== 'comment' && a.type !== 'line_comment' && a.type !== 'block_comment');
}

// --- literal kinds ------------------------------------------------------------------

export const INTERPOLATION_PARTS = new Set([
  'format_specifier', 'type_conversion', 'interpolation_brace', 'interpolation_alignment_clause', 'interpolation_format_clause',
]);

/** Kinds of alternatives (branches, elements): all constant → literal; any interpolated → interpolated. */
export function branchKinds(kinds) {
  if (kinds.every((k) => k === 'literal')) return 'literal';
  return kinds.includes('interpolated') ? 'interpolated' : 'nonliteral';
}

/** All parts constant → literal; a string part meets a non-constant → interpolated. */
export function partsKind(nodes, kindOf) {
  return nodes.map(kindOf).every((k) => k === 'literal') ? 'literal' : 'interpolated';
}

/** A template string / f-string / `"…#{x}"` / C# `$"…"` whose every substitution is itself constant. */
export function substitutionsAllLiteral(node, kindOf) {
  const subs = node.namedChildren.filter((c) => c.type === 'template_substitution' || c.type === 'interpolation');
  return subs.every((s) => s.namedChildren.filter((c) => !INTERPOLATION_PARTS.has(c.type)).every((c) => kindOf(c) === 'literal'));
}

/** `a + b` (or `a % b`): literal when both are, interpolated when a string meets a non-constant. */
export function combineKinds(left, right, kindOf, isStringy, leftMustBeString = false) {
  const l = kindOf(left);
  const r = kindOf(right);
  if (l === 'literal' && r === 'literal') return 'literal';
  const stringy = (n, k) => k === 'interpolated' || isStringy(n);
  if (leftMustBeString) return stringy(left, l) ? 'interpolated' : 'nonliteral';
  return stringy(left, l) || stringy(right, r) ? 'interpolated' : 'nonliteral';
}

// --- function scopes ------------------------------------------------------------------

/** Names bound by an assignment target (identifier or destructuring pattern). */
export function boundNames(target, out = []) {
  if (!target) return out;
  const t = target.type;
  if (t === 'identifier' || t === 'shorthand_property_identifier_pattern' || t === 'instance_variable') out.push(target.text);
  else if (t === 'pair_pattern') boundNames(target.childForFieldName('value'), out);
  else if (['object_pattern', 'array_pattern', 'pattern_list', 'tuple_pattern', 'list_pattern', 'assignment_pattern', 'object_assignment_pattern'].includes(t)) {
    for (const c of target.namedChildren) boundNames(c, out);
  }
  return out;
}

/** Every identifier in a function's parameter list (over-inclusive is safe: it only drops constants). */
export function parameterIdentifiers(fn) {
  const out = new Set();
  const params = fn.childForFieldName('parameters') ?? fn.childForFieldName('parameter');
  const stack = params ? [params] : [];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'identifier' || n.type === 'shorthand_property_identifier_pattern') out.add(n.text);
    for (const c of n.namedChildren) stack.push(c);
  }
  return out;
}

/** A variable declarator's value (C# gives it no field name). */
export function declaratorValue(d) {
  const v = d.childForFieldName('value');
  if (v) return v;
  const kids = d.namedChildren.filter((c) => c.type !== 'bracketed_argument_list' && c.type !== 'comment');
  return kids.length > 1 ? kids.at(-1) : null;
}

/**
 * [target, value] pairs for every assignment in `body`, not descending into
 * nested functions (`functions` holds their node types). `perNode(n)`, when
 * given, replaces the generic assignment forms for nodes that are not
 * variable declarators (Go's `:=`, `var`, `range`).
 */
export function collectAssignments(body, functions, perNode = null) {
  const out = [];
  const stack = body ? [body] : [];
  while (stack.length) {
    const n = stack.pop();
    if (n.type === 'variable_declarator') out.push([n.childForFieldName('name'), declaratorValue(n)]);
    else if (perNode) out.push(...perNode(n));
    else if (n.type === 'let_declaration') out.push([n.childForFieldName('pattern'), n.childForFieldName('value')]);
    else if (n.type === 'assignment_expression' || n.type === 'assignment' || n.type === 'compound_assignment_expr' || n.type === 'operator_assignment') {
      out.push([n.childForFieldName('left'), n.childForFieldName('right')]);
    }
    for (const c of n.namedChildren) if (!functions.has(c.type)) stack.push(c);
  }
  return out;
}
