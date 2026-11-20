// Python dialect for guarded status assignments (STAPI-002, FR-137).
// Rules in index.js.
import { pyString } from '../routes/python.js';
import { allValues, conditionValues, enumValue, literalValue, namedChildren, sameField, sameNode } from './common.js';

const FUNCTION_TYPES = new Set(['function_definition', 'lambda']);

function unwrap(node) {
  let n = node;
  while (n && n.type === 'parenthesized_expression') n = namedChildren(n)[0];
  return n ?? null;
}

/** Dotted qualifier text of identifiers (`OrderStatus`, `models.Status`), or null. */
function qualifier(node) {
  if (node?.type === 'identifier') return node.text;
  if (node?.type === 'attribute') {
    const object = qualifier(node.childForFieldName('object'));
    const attr = node.childForFieldName('attribute');
    return object && attr ? `${object}.${attr.text}` : null;
  }
  return null;
}

function fieldRef(node) {
  const n = unwrap(node);
  if (n?.type === 'identifier') return { receiver: '', field: n.text };
  if (n?.type === 'attribute') {
    const attr = n.childForFieldName('attribute');
    return attr ? { receiver: n.childForFieldName('object')?.text ?? '', field: attr.text } : null;
  }
  return null;
}

function value(node) {
  const n = unwrap(node);
  if (!n) return null;
  if (n.type === 'string') return literalValue(pyString(n));
  if (n.type === 'attribute') {
    return enumValue(qualifier(n.childForFieldName('object')), n.childForFieldName('attribute')?.text);
  }
  return null;
}

/** Values of a match case pattern (`Status.NEW`, `"new"`, `A | B`); null for captures, `_` and the rest. */
function patternValues(node) {
  if (!node) return null;
  if (node.type === 'case_pattern' || node.type === 'union_pattern') {
    const parts = namedChildren(node).map(patternValues);
    return parts.length > 0 && parts.every(Boolean) ? parts.flat() : null;
  }
  if (node.type === 'dotted_name') {
    const ids = namedChildren(node).map((c) => c.text);
    if (ids.length < 2) return null;
    const v = enumValue(ids.slice(0, -1).join('.'), ids[ids.length - 1]);
    return v ? [v] : null;
  }
  if (node.type === 'string') {
    const v = literalValue(pyString(node));
    return v ? [v] : null;
  }
  return null;
}

/** The operators of a comparison_operator (anonymous children: `==`, `in`, `is`, `not in`, ...). */
function comparisonOperators(node) {
  const ops = [];
  for (let i = 0; i < node.childCount; i++) {
    const c = node.child(i);
    if (!c.isNamed) ops.push(c.type);
  }
  return ops;
}

const dialect = {
  functionTypes: FUNCTION_TYPES,
  unwrap,
  fieldRef,
  value,

  functionName(fn) {
    return fn.type === 'function_definition' ? (fn.childForFieldName('name')?.text ?? null) : null;
  },

  assignment(node) {
    if (node.type !== 'assignment') return null;
    const ref = fieldRef(node.childForFieldName('left'));
    const right = node.childForFieldName('right');
    return ref && right ? { ref, value: right } : null;
  },

  logical(node) {
    if (node.type !== 'boolean_operator') return null;
    const op = node.childForFieldName('operator')?.type;
    if (op !== 'or' && op !== 'and') return null;
    return { op, left: node.childForFieldName('left'), right: node.childForFieldName('right') };
  },

  equality(node) {
    if (node.type !== 'comparison_operator') return null;
    const ops = comparisonOperators(node);
    const operands = namedChildren(node);
    if (ops.length !== 1 || operands.length !== 2 || (ops[0] !== '==' && ops[0] !== 'is')) return null;
    return operands;
  },

  /** `field in (A, B)` / `[A, B]` / `{A, B}`. */
  membership(node) {
    if (node.type !== 'comparison_operator') return null;
    const ops = comparisonOperators(node);
    const [subject, items] = namedChildren(node);
    if (ops.length !== 1 || ops[0] !== 'in' || !items) return null;
    if (!['tuple', 'list', 'set'].includes(items.type)) return null;
    return { subject, values: namedChildren(items).map(value) };
  },

  guard(anc, child, ref) {
    if (anc.type === 'if_statement' || anc.type === 'elif_clause') {
      if (!sameNode(child, anc.childForFieldName('consequence'))) return null;
      return conditionValues(anc.childForFieldName('condition'), ref, dialect);
    }
    if (anc.type === 'case_clause') {
      if (!sameNode(child, anc.childForFieldName('consequence'))) return null;
      const match = anc.parent?.parent;
      if (match?.type !== 'match_statement') return null;
      const subjects = match.childrenForFieldName('subject').filter(Boolean);
      if (subjects.length !== 1 || !sameField(fieldRef(subjects[0]), ref)) return null;
      const patterns = namedChildren(anc).filter((c) => c.type === 'case_pattern');
      const values = patterns.map(patternValues);
      return values.length > 0 && values.every(Boolean) ? allValues(values.flat()) : null;
    }
    return null;
  },
};

export const pythonDialect = dialect;
