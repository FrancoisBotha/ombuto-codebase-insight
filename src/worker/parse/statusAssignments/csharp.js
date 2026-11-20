// C# dialect for guarded status assignments (STAPI-002, FR-137).
// Rules in index.js. C# specifics: properties are fields here (`Status`,
// `this.Status`, `o.Status`); case labels and `is` tests are patterns
// (constant, `or`, parenthesised); switch expressions are
// `Status = Status switch { A => B, ... }`.
import { allValues, conditionValues, enumValue, literalValue, namedChildren, sameField, sameNode } from './common.js';

const FUNCTION_TYPES = new Set([
  'method_declaration',
  'constructor_declaration',
  'local_function_statement',
  'operator_declaration',
  'accessor_declaration',
  'lambda_expression',
  'anonymous_method_expression',
]);

function unwrap(node) {
  let n = node;
  while (n && n.type === 'parenthesized_expression') n = namedChildren(n)[0];
  return n ?? null;
}

/** Dotted qualifier text of identifiers (`OrderStatus`, `Orders.Status`), or null. */
function qualifier(node) {
  if (node?.type === 'identifier') return node.text;
  if (node?.type === 'member_access_expression') {
    const object = qualifier(node.childForFieldName('expression'));
    const name = node.childForFieldName('name');
    return object && name?.type === 'identifier' ? `${object}.${name.text}` : null;
  }
  return null;
}

function fieldRef(node) {
  const n = unwrap(node);
  if (n?.type === 'identifier') return { receiver: '', field: n.text };
  if (n?.type === 'member_access_expression') {
    const name = n.childForFieldName('name');
    if (name?.type !== 'identifier') return null;
    return { receiver: n.childForFieldName('expression')?.text ?? '', field: name.text };
  }
  return null;
}

function stringLiteral(node) {
  if (node?.type !== 'string_literal') return null;
  const parts = namedChildren(node);
  if (parts.some((c) => c.type !== 'string_literal_content')) return null;
  return parts.map((c) => c.text).join('');
}

function value(node) {
  const n = unwrap(node);
  if (!n) return null;
  if (n.type === 'string_literal') return literalValue(stringLiteral(n));
  if (n.type === 'member_access_expression') {
    const name = n.childForFieldName('name');
    if (name?.type !== 'identifier') return null;
    return enumValue(qualifier(n.childForFieldName('expression')), name.text);
  }
  return null;
}

/** Values of a pattern (`A`, `A or B`, `(A or B)`); null for `_`, `not`, type and relational patterns. */
function patternValues(node) {
  if (!node) return null;
  if (node.type === 'constant_pattern') {
    const v = value(namedChildren(node)[0]);
    return v ? [v] : null;
  }
  if (node.type === 'or_pattern') {
    const left = patternValues(node.childForFieldName('left'));
    const right = patternValues(node.childForFieldName('right'));
    return left && right ? [...left, ...right] : null;
  }
  if (node.type === 'parenthesized_pattern') return patternValues(namedChildren(node)[0]);
  return null;
}

/** Label values of a switch section (its patterns); null for `default` or a pattern that is not a value. */
function sectionValues(section) {
  const labels = namedChildren(section).filter((c) => c.type.endsWith('pattern'));
  if (labels.length === 0) return null;
  const values = labels.map(patternValues);
  return values.every(Boolean) ? values.flat() : null;
}

/** True when a switch section has no statements (only labels): a fall-through into the next. */
function isEmptySection(section) {
  return namedChildren(section).every((c) => c.type.endsWith('pattern') || c.type === 'when_clause');
}

const dialect = {
  functionTypes: FUNCTION_TYPES,
  unwrap,
  fieldRef,
  value,

  functionName(fn) {
    if (fn.type === 'lambda_expression' || fn.type === 'anonymous_method_expression' || fn.type === 'accessor_declaration') return null;
    return fn.childForFieldName('name')?.text ?? null;
  },

  assignment(node) {
    if (node.type !== 'assignment_expression') return null;
    if (node.childForFieldName('operator')?.type !== '=') return null;
    const ref = fieldRef(node.childForFieldName('left'));
    const right = node.childForFieldName('right');
    return ref && right ? { ref, value: right } : null;
  },

  logical(node) {
    if (node.type !== 'binary_expression') return null;
    const op = node.childForFieldName('operator')?.type;
    if (op !== '||' && op !== '&&') return null;
    return { op: op === '||' ? 'or' : 'and', left: node.childForFieldName('left'), right: node.childForFieldName('right') };
  },

  equality(node) {
    if (node.type !== 'binary_expression' || node.childForFieldName('operator')?.type !== '==') return null;
    return [node.childForFieldName('left'), node.childForFieldName('right')];
  },

  /** `Status is A or B`. */
  membership(node) {
    if (node.type !== 'is_pattern_expression') return null;
    return { subject: node.childForFieldName('expression'), values: patternValues(node.childForFieldName('pattern')) ?? [null] };
  },

  guard(anc, child, ref) {
    if (anc.type === 'if_statement') {
      if (!sameNode(child, anc.childForFieldName('consequence'))) return null;
      return conditionValues(anc.childForFieldName('condition'), ref, dialect);
    }
    if (anc.type === 'switch_section') {
      if (child.type.endsWith('pattern')) return null;
      const sw = anc.parent?.parent;
      if (sw?.type !== 'switch_statement' || !sameField(fieldRef(sw.childForFieldName('value')), ref)) return null;
      // This section's labels plus the empty (fall-through) sections right before it.
      const sections = namedChildren(anc.parent);
      const values = [];
      for (let i = sections.findIndex((s) => sameNode(s, anc)) - 1; i >= 0; i--) {
        const prev = sections[i];
        if (prev.type !== 'switch_section' || !isEmptySection(prev)) break;
        const v = sectionValues(prev);
        if (!v) return null;
        values.unshift(...v);
      }
      const own = sectionValues(anc);
      return own ? allValues([...values, ...own]) : null;
    }
    return null;
  },

  /** Arms of `Status = Status switch { A => B, ... }`, one per arm with a value pattern and a value result. */
  switchExpressionArms(node, ref) {
    const sw = unwrap(node);
    if (sw?.type !== 'switch_expression') return null;
    const [subject, ...rest] = namedChildren(sw);
    if (!sameField(fieldRef(subject), ref)) return null;
    const arms = [];
    for (const arm of rest) {
      if (arm.type !== 'switch_expression_arm') continue;
      const parts = namedChildren(arm);
      const guard = patternValues(parts[0]);
      const assigned = value(parts[parts.length - 1]);
      if (guard && assigned && parts.length >= 2) arms.push({ node: arm, guard, assigned });
    }
    return arms;
  },
};

export const csharpDialect = dialect;
