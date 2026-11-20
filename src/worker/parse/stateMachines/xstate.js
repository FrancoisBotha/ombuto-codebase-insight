// XState machine definitions (STAPI-001, epic 20 FR-136) in TS / JS / TSX.
//
// A machine is a call to
//   createMachine(config)              anywhere (the name is distinctive)
//   <expr>.createMachine(config)       setup({...}).createMachine (v5), xstate.createMachine
//   Machine(config) / <expr>.Machine   XState v4, only when the file imports xstate
// whose first argument is an object literal (after `as` / `satisfies` /
// parentheses). The config is read as written, never evaluated:
//   id        the machine name (else the variable it is assigned to, else machine@L<line>)
//   initial   the initial state
//   states    state keys, nested ones flattened to dotted paths (`red.walk`), pre-order
//   on        per state: event → target. A target is a string, { target }
//             (no target = targetless, target null), an array of those (guarded
//             alternatives, one transition each) or { target: [...] }. v4's
//             array form `on: [{ event, target }]` is read too. A root-level
//             `on` applies in any state, so its source is '*'.
// Targets resolve like XState does: 'x' is a sibling of the source state,
// '.x' a child, '#id' / '#id.x' the state with that `id`. An unknown '#id'
// is kept as written.
//
// Anything that is not a literal (a variable config, spreads, computed keys,
// call results, variable targets) is skipped for that part only: a machine
// whose config is not an object literal is not recorded; a state whose value
// is not an object keeps its name but nothing under it.
import { lineOf, namedChildren, stringValue, walk } from '../routes/common.js';

/** Wrappers around an expression that do not change its value. */
const WRAPPERS = new Set(['parenthesized_expression', 'as_expression', 'satisfies_expression', 'non_null_expression', 'type_assertion']);

/** The expression inside `(x)`, `x as T`, `x satisfies T`, `x!` and `<T>x`. */
function unwrap(node) {
  let n = node;
  while (n && WRAPPERS.has(n.type)) {
    const inner = n.type === 'type_assertion' ? namedChildren(n).at(-1) : namedChildren(n)[0];
    if (!inner) return n;
    n = inner;
  }
  return n;
}

/** True when the file imports xstate or an @xstate/* package. */
function importsXState(imports) {
  return imports.some((i) => i.specifier === 'xstate' || i.specifier.startsWith('@xstate/'));
}

/**
 * An object literal's entries with literal keys, in source order, as
 * { key, keyNode, value } (value null for a shorthand property, which is a
 * variable). Spreads, computed keys and methods are skipped.
 */
function literalEntries(node) {
  const out = [];
  if (node?.type !== 'object') return out;
  for (const child of namedChildren(node)) {
    if (child.type === 'pair') {
      const keyNode = child.childForFieldName('key');
      const value = child.childForFieldName('value');
      if (!keyNode || !value) continue;
      let key = null;
      if (keyNode.type === 'property_identifier' || keyNode.type === 'number') key = keyNode.text;
      else key = stringValue(keyNode);
      if (key === null) continue;
      out.push({ key, keyNode, value: unwrap(value) });
    } else if (child.type === 'shorthand_property_identifier') {
      out.push({ key: child.text, keyNode: child, value: null });
    }
  }
  return out;
}

/** First entry named `key`, or undefined. */
const entry = (entries, key) => entries.find((e) => e.key === key);

/** The machine's callee kind: true when `call` creates an XState machine. */
function isMachineCall(call, xstateImported) {
  const fn = call.childForFieldName('function');
  if (!fn) return false;
  let name = null;
  if (fn.type === 'identifier') name = fn.text;
  else if (fn.type === 'member_expression') name = fn.childForFieldName('property')?.text ?? null;
  if (name === 'createMachine') return true;
  return name === 'Machine' && xstateImported;
}

/** Name of the variable / property the call's value is assigned to, or null. */
function assignedName(call) {
  let n = call;
  while (n.parent && WRAPPERS.has(n.parent.type)) n = n.parent;
  const parent = n.parent;
  if (!parent) return null;
  if (parent.type === 'variable_declarator') {
    const name = parent.childForFieldName('name');
    return name?.type === 'identifier' ? name.text : null;
  }
  if (parent.type === 'assignment_expression') {
    const left = parent.childForFieldName('left');
    if (left?.type === 'identifier') return left.text;
    if (left?.type === 'member_expression') return left.childForFieldName('property')?.text ?? null;
  }
  if (parent.type === 'pair') {
    const key = parent.childForFieldName('key');
    return key ? (stringValue(key) ?? key.text) : null;
  }
  return null;
}

/** Target strings of one transition value: null = targetless; undefined = not a literal (skip). */
function targetsOf(value) {
  const s = stringValue(value);
  if (s !== null) return [s];
  if (value?.type !== 'object') return undefined;
  const target = entry(literalEntries(value), 'target');
  if (!target) {
    // A spread could hide a target, so only a spread-free object is targetless.
    return namedChildren(value).some((c) => c.type === 'spread_element') ? undefined : [null];
  }
  const one = stringValue(target.value);
  if (one !== null) return [one];
  if (target.value?.type === 'array') {
    const items = namedChildren(target.value).map(stringValue).filter((x) => x !== null);
    return items.length > 0 ? items : undefined;
  }
  return undefined;
}

/**
 * Reads one machine config.
 *
 * @returns {{ name: string|null, initialState: string|null, states: string[],
 *             transitions: Array<{event: string, source: string, target: string|null, line: number}> }}
 */
function readConfig(config) {
  const states = [];
  const ids = new Map(); // state id → path (array)
  const raw = []; // { event, path, target (as written | null), line }

  const addTransitions = (event, path, value, line) => {
    const items = value?.type === 'array' ? namedChildren(value).map((v) => [unwrap(v), lineOf(v)]) : [[value, line]];
    for (const [v, l] of items) {
      const targets = targetsOf(v);
      if (!targets) continue;
      for (const target of targets) raw.push({ event, path, target, line: l });
    }
  };

  const readOn = (on, path) => {
    if (on?.type === 'object') {
      for (const e of literalEntries(on)) {
        if (e.value) addTransitions(e.key, path, e.value, lineOf(e.keyNode));
      }
    } else if (on?.type === 'array') {
      // XState v4: on: [{ event: 'X', target: 'y' }, ...]
      for (const item of namedChildren(on).map(unwrap)) {
        const event = stringValue(entry(literalEntries(item), 'event')?.value);
        if (event !== null) addTransitions(event, path, item, lineOf(item));
      }
    }
  };

  const readStateNode = (node, path) => {
    const entries = literalEntries(node);
    const id = stringValue(entry(entries, 'id')?.value);
    if (id !== null && path.length > 0) ids.set(id, path);
    for (const e of entries) {
      if (e.key === 'on') readOn(e.value, path);
      else if (e.key === 'states' && e.value?.type === 'object') {
        for (const child of literalEntries(e.value)) {
          const childPath = [...path, child.key];
          states.push(childPath.join('.'));
          if (child.value?.type === 'object') readStateNode(child.value, childPath);
        }
      }
    }
  };

  const rootEntries = literalEntries(config);
  const name = stringValue(entry(rootEntries, 'id')?.value);
  if (name !== null) ids.set(name, []);
  readStateNode(config, []);

  const resolve = (path, target) => {
    if (target === null) return null;
    let parts;
    if (target.startsWith('#')) {
      const [id, ...rest] = target.slice(1).split('.');
      if (!ids.has(id)) return target;
      parts = [...ids.get(id), ...rest];
    } else if (target.startsWith('.')) {
      parts = [...path, ...target.slice(1).split('.')];
    } else {
      // A sibling of the source state; at the root (no parent) a child.
      parts = [...(path.length > 0 ? path.slice(0, -1) : path), ...target.split('.')];
    }
    parts = parts.filter((p) => p !== '');
    return parts.length > 0 ? parts.join('.') : target;
  };

  const transitions = raw
    .map((t) => ({
      event: t.event,
      source: t.path.length > 0 ? t.path.join('.') : '*',
      target: resolve(t.path, t.target),
      line: t.line,
    }))
    .sort((a, b) => a.line - b.line);

  return {
    name,
    initialState: stringValue(entry(rootEntries, 'initial')?.value),
    states,
    transitions,
  };
}

/**
 * XState machines declared in a TS / JS / TSX tree.
 *
 * @param {{ root: object, imports?: Array<{specifier: string}> }} args
 * @returns {Array<{kind: 'xstate', name: string, initialState: string|null, states: string[], line: number,
 *                  transitions: Array<{event: string, source: string, target: string|null, line: number}>}>}
 */
export function detectXStateMachines({ root, imports = [] }) {
  const xstateImported = importsXState(imports);
  const machines = [];
  walk(root, (node) => {
    if (node.type !== 'call_expression' || !isMachineCall(node, xstateImported)) return true;
    const args = namedChildren(node.childForFieldName('arguments'));
    const config = unwrap(args[0]);
    if (config?.type !== 'object') return true;
    const line = lineOf(node);
    const read = readConfig(config);
    machines.push({
      kind: 'xstate',
      name: read.name ?? assignedName(node) ?? `machine@L${line}`,
      initialState: read.initialState,
      states: read.states,
      line,
      transitions: read.transitions,
    });
    return true;
  });
  return machines;
}
