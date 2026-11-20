// TS / JS / TSX dialect for guarded status assignments (STAPI-002, FR-137).
// Rules in index.js.
import { stringValue } from '../routes/common.js';
import { allValues, conditionValues, enumValue, literalValue, namedChildren, sameField, sameNode } from './common.js';

const FUNCTION_TYPES = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'function',
  'generator_function',
  'arrow_function',
  'method_definition',
]);

function unwrap(node) {
  let n = node;
  while (n && n.type === 'parenthesized_expression') n = namedChildren(n)[0];
  return n ?? null;
}

/** Dotted qualifier text of identifiers (`OrderStatus`, `Order.Status`), or null. */
function qualifier(node) {
  if (node?.type === 'identifier') return node.text;
  if (node?.type === 'member_expression') {
    const object = qualifier(node.childForFieldName('object'));
    const property = node.childForFieldName('property');
    return object && property?.type === 'property_identifier' ? `${object}.${property.text}` : null;
  }
  return null;
}

function fieldRef(node) {
  const n = unwrap(node);
  if (n?.type === 'identifier') return { receiver: '', field: n.text };
  if (n?.type === 'member_expression') {
    const property = n.childForFieldName('property');
    if (property?.type !== 'property_identifier') return null;
    return { receiver: n.childForFieldName('object')?.text ?? '', field: property.text };
  }
  return null;
}

function value(node) {
  const n = unwrap(node);
  if (!n) return null;
  if (n.type === 'string' || n.type === 'template_string') return literalValue(stringValue(n));
  if (n.type === 'member_expression') {
    const property = n.childForFieldName('property');
    if (property?.type !== 'property_identifier') return null;
    return enumValue(qualifier(n.childForFieldName('object')), property.text);
  }
  return null;
}

function operator(node) {
  return node.childForFieldName('operator')?.type ?? null;
}

const dialect = {
  functionTypes: FUNCTION_TYPES,
  unwrap,
  fieldRef,
  value,

  functionName(fn) {
    const name = fn.childForFieldName('name');
    if (name) return name.text;
    const parent = fn.parent;
    if (parent?.type === 'variable_declarator') return parent.childForFieldName('name')?.text ?? null;
    if (parent?.type === 'pair') return parent.childForFieldName('key')?.text ?? null;
    if (parent?.type === 'public_field_definition' || parent?.type === 'field_definition') {
      return (parent.childForFieldName('name') ?? parent.childForFieldName('property'))?.text ?? null;
    }
    return null;
  },

  assignment(node) {
    if (node.type !== 'assignment_expression') return null;
    const ref = fieldRef(node.childForFieldName('left'));
    const right = node.childForFieldName('right');
    return ref && right ? { ref, value: right } : null;
  },

  logical(node) {
    if (node.type !== 'binary_expression') return null;
    const op = operator(node);
    if (op !== '||' && op !== '&&') return null;
    return { op: op === '||' ? 'or' : 'and', left: node.childForFieldName('left'), right: node.childForFieldName('right') };
  },

  equality(node) {
    if (node.type !== 'binary_expression') return null;
    const op = operator(node);
    if (op !== '===' && op !== '==') return null;
    return [node.childForFieldName('left'), node.childForFieldName('right')];
  },

  /** `[A, B].includes(field)`. */
  membership(node) {
    if (node.type !== 'call_expression') return null;
    const fn = node.childForFieldName('function');
    if (fn?.type !== 'member_expression' || fn.childForFieldName('property')?.text !== 'includes') return null;
    const array = unwrap(fn.childForFieldName('object'));
    const args = namedChildren(node.childForFieldName('arguments'));
    if (array?.type !== 'array' || args.length !== 1) return null;
    return { subject: args[0], values: namedChildren(array).map(value) };
  },

  guard(anc, child, ref) {
    if (anc.type === 'if_statement') {
      if (!sameNode(child, anc.childForFieldName('consequence'))) return null;
      return conditionValues(anc.childForFieldName('condition'), ref, dialect);
    }
    if (anc.type === 'switch_case') {
      const label = anc.childForFieldName('value');
      if (sameNode(child, label)) return null;
      const sw = anc.parent?.parent;
      if (sw?.type !== 'switch_statement' || !sameField(fieldRef(sw.childForFieldName('value')), ref)) return null;
      // This case's label plus the empty (fall-through) cases right before it.
      const cases = namedChildren(anc.parent);
      const labels = [label];
      for (let i = cases.findIndex((c) => sameNode(c, anc)) - 1; i >= 0; i--) {
        const prev = cases[i];
        if (prev.type !== 'switch_case' || namedChildren(prev).length > 1) break;
        labels.unshift(prev.childForFieldName('value'));
      }
      return allValues(labels.map(value));
    }
    return null;
  },
};

export const javascriptDialect = dialect;
