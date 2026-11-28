// Java dialect for guarded status assignments (STAPI-002, FR-137).
// Rules in index.js. Java specifics: getStatus() reads and setStatus(x)
// writes the field `status`; case labels are bare enum constants (`case
// PAID:`), so a label may be an identifier; switch statements and switch
// expressions both parse as switch_expression.
import { allValues, conditionValues, enumValue, literalValue, namedChildren, sameField, sameNode } from './common.js';

const FUNCTION_TYPES = new Set(['method_declaration', 'constructor_declaration', 'compact_constructor_declaration', 'lambda_expression']);
const SWITCH_TYPES = new Set(['switch_expression', 'switch_statement']);
/** Factory calls whose arguments are a set of values: EnumSet.of, Set.of, List.of, Arrays.asList. */
const COLLECTION_FACTORIES = new Set(['of', 'asList']);

function unwrap(node) {
  let n = node;
  while (n && n.type === 'parenthesized_expression') n = namedChildren(n)[0];
  return n ?? null;
}

function lowerFirst(s) {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** Dotted qualifier text of identifiers (`Status`, `Order.Status`), or null. */
function qualifier(node) {
  if (node?.type === 'identifier') return node.text;
  if (node?.type === 'field_access') {
    const object = qualifier(node.childForFieldName('object'));
    const field = node.childForFieldName('field');
    return object && field ? `${object}.${field.text}` : null;
  }
  return null;
}

function args(call) {
  return namedChildren(call.childForFieldName('arguments'));
}

function fieldRef(node) {
  const n = unwrap(node);
  if (n?.type === 'identifier') return { receiver: '', field: n.text };
  if (n?.type === 'field_access') {
    const field = n.childForFieldName('field');
    return field ? { receiver: n.childForFieldName('object')?.text ?? '', field: field.text } : null;
  }
  if (n?.type === 'method_invocation') {
    const name = n.childForFieldName('name')?.text ?? '';
    if (/^get[A-Z]/.test(name) && args(n).length === 0) {
      return { receiver: n.childForFieldName('object')?.text ?? '', field: lowerFirst(name.slice(3)) };
    }
  }
  return null;
}

function stringLiteral(node) {
  if (node?.type !== 'string_literal') return null;
  if (namedChildren(node).some((c) => c.type !== 'string_fragment')) return null;
  return namedChildren(node).map((c) => c.text).join('');
}

function value(node) {
  const n = unwrap(node);
  if (!n) return null;
  if (n.type === 'string_literal') return literalValue(stringLiteral(n));
  if (n.type === 'field_access') {
    return enumValue(qualifier(n.childForFieldName('object')), n.childForFieldName('field')?.text);
  }
  return null;
}

/** A case label value: a value, or a bare enum constant (`case PAID:`). */
function labelValue(node) {
  if (node?.type === 'identifier') return { enumName: null, value: node.text };
  return value(node);
}

/** Values of a case's switch_label(s); null for `default` or anything not a value. */
function labelValues(caseNode) {
  const labels = namedChildren(caseNode).filter((c) => c.type === 'switch_label');
  const values = [];
  for (const label of labels) {
    const parts = namedChildren(label);
    if (parts.length === 0) return null; // default
    values.push(...parts.map(labelValue));
  }
  return allValues(values);
}

/** True when `sw` is a switch statement / expression on the field `ref`. */
function isSwitchOn(sw, ref) {
  return Boolean(sw) && SWITCH_TYPES.has(sw.type) && sameField(fieldRef(sw.childForFieldName('condition')), ref);
}

const dialect = {
  functionTypes: FUNCTION_TYPES,
  unwrap,
  fieldRef,
  value,

  functionName(fn) {
    return fn.type === 'lambda_expression' ? null : (fn.childForFieldName('name')?.text ?? null);
  },

  assignment(node) {
    if (node.type === 'assignment_expression') {
      if (node.childForFieldName('operator')?.type !== '=') return null;
      const ref = fieldRef(node.childForFieldName('left'));
      const right = node.childForFieldName('right');
      return ref && right ? { ref, value: right } : null;
    }
    if (node.type === 'method_invocation') {
      const name = node.childForFieldName('name')?.text ?? '';
      const a = args(node);
      if (!/^set[A-Z]/.test(name) || a.length !== 1) return null;
      // A setter call is a property write, so a member access even with no receiver (QFP-005).
      const ref = { receiver: node.childForFieldName('object')?.text ?? '', field: lowerFirst(name.slice(3)), member: true };
      return { ref, value: a[0] };
    }
    return null;
  },

  logical(node) {
    if (node.type !== 'binary_expression') return null;
    const op = node.childForFieldName('operator')?.type;
    if (op !== '||' && op !== '&&') return null;
    return { op: op === '||' ? 'or' : 'and', left: node.childForFieldName('left'), right: node.childForFieldName('right') };
  },

  /** `a == b`, `a.equals(b)`, `Objects.equals(a, b)`. */
  equality(node) {
    if (node.type === 'binary_expression') {
      return node.childForFieldName('operator')?.type === '==' ? [node.childForFieldName('left'), node.childForFieldName('right')] : null;
    }
    if (node.type === 'method_invocation' && node.childForFieldName('name')?.text === 'equals') {
      const a = args(node);
      const object = node.childForFieldName('object');
      if (a.length === 1 && object) return [object, a[0]];
      if (a.length === 2 && object?.text === 'Objects') return a;
    }
    return null;
  },

  /** `EnumSet.of(A, B).contains(field)` and the Set.of / List.of / Arrays.asList forms. */
  membership(node) {
    if (node.type !== 'method_invocation' || node.childForFieldName('name')?.text !== 'contains') return null;
    const a = args(node);
    const set = unwrap(node.childForFieldName('object'));
    if (a.length !== 1 || set?.type !== 'method_invocation') return null;
    if (!COLLECTION_FACTORIES.has(set.childForFieldName('name')?.text)) return null;
    return { subject: a[0], values: args(set).map(value) };
  },

  guard(anc, child, ref) {
    if (anc.type === 'if_statement') {
      if (!sameNode(child, anc.childForFieldName('consequence'))) return null;
      return conditionValues(anc.childForFieldName('condition'), ref, dialect);
    }
    if (anc.type === 'switch_block_statement_group' || anc.type === 'switch_rule') {
      if (child.type === 'switch_label' || !isSwitchOn(anc.parent?.parent, ref)) return null;
      // This case's labels plus the empty (fall-through) groups right before it.
      const groups = namedChildren(anc.parent);
      const values = [];
      for (let i = groups.findIndex((g) => sameNode(g, anc)) - 1; i >= 0; i--) {
        const prev = groups[i];
        if (prev.type !== 'switch_block_statement_group' || namedChildren(prev).some((c) => c.type !== 'switch_label')) break;
        const v = labelValues(prev);
        if (!v) return null;
        values.unshift(...v);
      }
      const own = labelValues(anc);
      return own ? [...values, ...own] : null;
    }
    return null;
  },

  /** Arms of `field = switch (field) { case A -> B; ... }`, one per arm with a value result. */
  switchExpressionArms(node, ref) {
    const sw = unwrap(node);
    if (sw?.type !== 'switch_expression' || !isSwitchOn(sw, ref)) return null;
    const arms = [];
    for (const rule of namedChildren(sw.childForFieldName('body'))) {
      if (rule.type !== 'switch_rule') continue;
      const guard = labelValues(rule);
      const body = namedChildren(rule).find((c) => c.type !== 'switch_label');
      const result = body?.type === 'expression_statement' ? namedChildren(body)[0] : body;
      const assigned = value(result);
      if (guard && assigned) arms.push({ node: rule, guard, assigned });
    }
    return arms;
  },
};

export const javaDialect = dialect;
