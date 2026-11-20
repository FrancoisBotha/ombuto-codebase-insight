// Python `transitions` machine definitions (STAPI-001, epic 20 FR-136).
//
// A machine is a call to Machine(...) or any class whose name ends in
// `Machine` (HierarchicalMachine, GraphMachine, LockedMachine, ...), plain or
// through an attribute (`transitions.Machine`), in a file that imports
// `transitions` or a submodule of it. Arguments follow the library's order,
// Machine(model, states, initial, transitions, ...), and keywords win over
// positions:
//   states       a list / tuple of names; a dict state gives its 'name'
//   initial      a name (or a dict state's 'name')
//   transitions  a list of [trigger, source, dest] lists / tuples, or
//                {'trigger', 'source', 'dest'} dicts, or dict(trigger=..., ...)
//   name         the machine name; else the model class when assigned to
//                `self.<attr>` inside a class, else the variable, else machine@L<line>
// source may be a name, '*' (any state, kept as '*') or a list of names (one
// transition per source); dest None is an internal transition (target null)
// and dest '=' a reflexive one (target = source).
//
// Values that are not literals (a variable states list, a transition built by
// a call, a variable source or dest) are skipped for that part only.
import { lineOf, namedChildren, walk } from '../routes/common.js';
import { importsModule, pyCall, pyString } from '../routes/python.js';

/** Positions of Machine's leading arguments. */
const POSITIONAL = { states: 1, initial: 2, transitions: 3 };

/** The argument by keyword, else by position, else undefined. */
function argument(call, name) {
  return call.keywords.get(name) ?? call.positional[POSITIONAL[name]];
}

/** A dict literal's string-keyed entries as a Map of key → value node. */
function dictEntries(node) {
  const out = new Map();
  for (const pair of namedChildren(node)) {
    if (pair.type !== 'pair') continue;
    const key = pyString(pair.childForFieldName('key'));
    const value = pair.childForFieldName('value');
    if (key !== null && value) out.set(key, value);
  }
  return out;
}

/** A state's name: a string, or a dict / dict(...) state's 'name'; null otherwise. */
function stateName(node) {
  const s = pyString(node);
  if (s !== null) return s;
  if (node?.type === 'dictionary') return pyString(dictEntries(node).get('name'));
  const call = pyCall(node);
  if (call?.name === 'dict' && !call.receiver) return pyString(call.keywords.get('name'));
  return null;
}

/** The parts of one transition entry as { trigger, source, dest } nodes, or null when it is not a literal. */
function transitionParts(node) {
  if (node?.type === 'list' || node?.type === 'tuple') {
    const [trigger, source, dest] = namedChildren(node);
    return { trigger, source, dest };
  }
  if (node?.type === 'dictionary') {
    const e = dictEntries(node);
    return { trigger: e.get('trigger'), source: e.get('source'), dest: e.get('dest') };
  }
  const call = pyCall(node);
  if (call?.name === 'dict' && !call.receiver) {
    return { trigger: call.keywords.get('trigger'), source: call.keywords.get('source'), dest: call.keywords.get('dest') };
  }
  return null;
}

/** Literal source names of a transition (a name or a list of names; non-literal items dropped). */
function sourcesOf(node) {
  const one = pyString(node);
  if (one !== null) return [one];
  if (node?.type !== 'list' && node?.type !== 'tuple') return [];
  return namedChildren(node).map(pyString).filter((s) => s !== null);
}

/** Transitions of one `transitions=` value, in source order. */
function readTransitions(node) {
  const out = [];
  if (node?.type !== 'list' && node?.type !== 'tuple') return out;
  for (const item of namedChildren(node)) {
    const parts = transitionParts(item);
    if (!parts) continue;
    const event = pyString(parts.trigger);
    if (event === null || !parts.dest) continue;
    const isNone = parts.dest.type === 'none';
    const dest = isNone ? null : pyString(parts.dest);
    if (!isNone && dest === null) continue;
    for (const source of sourcesOf(parts.source)) {
      out.push({ event, source, target: dest === '=' ? source : dest, line: lineOf(item) });
    }
  }
  return out;
}

/** Name of the class around `node`, or null. */
function enclosingClass(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'class_definition') return n.childForFieldName('name')?.text ?? null;
  }
  return null;
}

/** The model class or variable the machine is assigned to, or null. */
function assignedName(call) {
  const parent = call.parent;
  if (parent?.type !== 'assignment') return null;
  const left = parent.childForFieldName('left');
  if (left?.type === 'identifier') return left.text;
  if (left?.type === 'attribute') {
    const object = left.childForFieldName('object');
    if (object?.type === 'identifier' && object.text === 'self') {
      const cls = enclosingClass(call);
      if (cls) return cls;
    }
    return left.childForFieldName('attribute')?.text ?? null;
  }
  return null;
}

/**
 * `transitions` machines declared in a Python tree.
 *
 * @param {{ root: object, imports?: Array<{specifier: string}> }} args
 * @returns {Array<{kind: 'transitions', name: string, initialState: string|null, states: string[], line: number,
 *                  transitions: Array<{event: string, source: string, target: string|null, line: number}>}>}
 */
export function detectTransitionsMachines({ root, imports = [] }) {
  if (!importsModule(imports, 'transitions')) return [];
  const machines = [];
  walk(root, (node) => {
    if (node.type !== 'call') return true;
    const call = pyCall(node);
    if (!call?.name || !call.name.endsWith('Machine')) return true;
    const line = lineOf(node);
    const statesNode = argument(call, 'states');
    const states =
      statesNode?.type === 'list' || statesNode?.type === 'tuple'
        ? namedChildren(statesNode).map(stateName).filter((s) => s !== null)
        : [];
    const initialNode = argument(call, 'initial');
    machines.push({
      kind: 'transitions',
      name: pyString(call.keywords.get('name')) ?? assignedName(node) ?? `machine@L${line}`,
      initialState: initialNode ? stateName(initialNode) : null,
      states,
      line,
      transitions: readTransitions(argument(call, 'transitions')),
    });
    return true;
  });
  return machines;
}
