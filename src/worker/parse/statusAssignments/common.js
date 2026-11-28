// Shared engine for guarded status assignments (STAPI-002, epic 20 FR-137).
// Each language supplies a dialect (javascript.js, python.js, java.js,
// csharp.js) that knows its node types; this file walks the tree and applies
// the rules in index.js.
import { lineOf, namedChildren, walk } from '../routes/common.js';

export { lineOf, namedChildren };

/** Receivers that mean "this object": `this.status`, `self.status` and bare `status` are the same field. */
const SELF_RECEIVERS = new Set(['', 'this', 'self']);

function normReceiver(receiver) {
  const r = String(receiver ?? '').replace(/\s+/g, '');
  return SELF_RECEIVERS.has(r) ? '' : r;
}

/** True when two field references ({ receiver, field }) name the same field on the same object. */
export function sameField(a, b) {
  return Boolean(a && b) && a.field === b.field && normReceiver(a.receiver) === normReceiver(b.receiver);
}

/** True when two nodes are the same tree node. */
export function sameNode(a, b) {
  return Boolean(a && b) && a.id === b.id;
}

/**
 * An enum member value from its qualifier text (`OrderStatus`, `Order.Status`)
 * and member name, or null. The qualifier's last segment must start with a
 * capital letter, the enum / class naming convention in all four languages;
 * that is what tells `Status.PAID` from `other.status`.
 */
export function enumValue(qualifier, name) {
  if (!qualifier || !name) return null;
  const last = qualifier.split('.').pop();
  if (!/^[A-Z]/.test(last)) return null;
  return { enumName: qualifier, value: name };
}

/** A string literal value, or null. */
export function literalValue(text) {
  return text === null || text === undefined ? null : { enumName: null, value: text };
}

/** The values when every one was recognised (and there is at least one); null otherwise. */
export function allValues(values) {
  if (!values || values.length === 0 || values.some((v) => !v)) return null;
  return values;
}

/**
 * Guard values of a condition for the field `ref`, or null when the
 * condition is not a guard on that field. `a || b` needs both sides to test
 * the field; `a && b` takes the first side that does.
 */
export function conditionValues(node, ref, d) {
  const n = d.unwrap(node);
  if (!n) return null;
  const logical = d.logical(n);
  if (logical) {
    const left = conditionValues(logical.left, ref, d);
    const right = conditionValues(logical.right, ref, d);
    if (logical.op === 'or') return left && right ? [...left, ...right] : null;
    return left ?? right;
  }
  const eq = d.equality(n);
  if (eq) {
    const [a, b] = eq;
    if (sameField(d.fieldRef(a), ref)) return allValues([d.value(b)]);
    if (sameField(d.fieldRef(b), ref)) return allValues([d.value(a)]);
    return null;
  }
  const m = d.membership(n);
  if (m && sameField(d.fieldRef(m.subject), ref)) return allValues(m.values);
  return null;
}

/** Name of the nearest named function or method around `node`; null at top level. */
function enclosingFunctionName(node, d) {
  for (let n = node.parent; n; n = n.parent) {
    if (!d.functionTypes.has(n.type)) continue;
    const name = d.functionName(n);
    if (name) return name;
  }
  return null;
}

/**
 * The guard values for an assignment to `ref`: the nearest enclosing guard on
 * the same field, up to the enclosing function. Null when there is none.
 */
function findGuard(node, ref, d) {
  let child = node;
  for (let anc = node.parent; anc && !d.functionTypes.has(anc.type); anc = anc.parent) {
    const values = d.guard(anc, child, ref);
    if (values && values.length > 0) return values;
    child = anc;
  }
  return null;
}

function unique(values) {
  return [...new Set(values)];
}

/**
 * True when an assignment target is a member access (QFP-005): it has a
 * receiver (`this.status`, `self.status`, `order.status`) or the dialect marks
 * it as one (Java `setStatus(x)`). A bare name (`status = ...`) is not.
 */
export function isMemberAccess(ref) {
  if (typeof ref?.member === 'boolean') return ref.member;
  return String(ref?.receiver ?? '').trim() !== '';
}

/**
 * Guarded status assignments in a tree for one dialect, by line.
 *
 * @returns {Array<{enumName: string|null, field: string, memberAccess: boolean, guardValues: string[],
 *                  assignedValue: string, functionName: string|null, line: number}>}
 */
export function collectAssignments(root, d) {
  const out = [];
  const push = (node, ref, guard, assigned) => {
    out.push({
      enumName: assigned.enumName,
      field: ref.field,
      memberAccess: isMemberAccess(ref),
      guardValues: unique(guard.map((v) => v.value)),
      assignedValue: assigned.value,
      functionName: enclosingFunctionName(node, d),
      line: lineOf(node),
    });
  };
  walk(root, (node) => {
    const a = d.assignment(node);
    if (!a) return;
    const arms = d.switchExpressionArms ? d.switchExpressionArms(a.value, a.ref) : null;
    if (arms) {
      for (const arm of arms) push(arm.node, a.ref, arm.guard, arm.assigned);
      return;
    }
    const assigned = d.value(a.value);
    if (!assigned) return;
    const guard = findGuard(node, a.ref, d);
    if (guard) push(node, a.ref, guard, assigned);
  });
  return out.sort((x, y) => x.line - y.line);
}
