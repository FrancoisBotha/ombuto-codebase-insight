// Declared state machine extraction (STAPI-001, epic 20 FR-136), one module
// per kind:
//   xstate.js       XState createMachine / setup(...).createMachine / Machine (TS, JS, TSX)
//   transitions.js  Python `transitions` Machine(...) and its extension classes
// Each rule is `({ root, imports }) => machines` and runs on the tree the
// symbol extractor already parsed (no extra parse). A machine is
//   { kind, name, initialState, states, line,
//     transitions: [{ event, source, target, line }] }
// with states as dotted paths, source '*' for "any state" and target null
// for a targetless / internal transition. Extract files writes them to
// raw_state_machine and raw_state_transition (Schema.ddl). Only literal
// definitions are read; non-literal parts are skipped (see each rule).
import { detectXStateMachines } from './xstate.js';
import { detectTransitionsMachines } from './transitions.js';

/** State machine rules by kind (raw_state_machine.kind). */
export const STATE_MACHINE_RULES = Object.freeze({
  xstate: detectXStateMachines,
  transitions: detectTransitionsMachines,
});

/** Kinds whose rules run for each language (raw_blob.language / grammar id). */
export const STATE_MACHINE_KINDS_BY_LANGUAGE = Object.freeze({
  javascript: ['xstate'],
  typescript: ['xstate'],
  tsx: ['xstate'],
  python: ['transitions'],
});

/**
 * State machines declared in a parsed blob, by line. Never throws: a rule
 * that fails yields no machines for the blob, so the rest of the blob's
 * facts are still written.
 *
 * @param {{ language: string, root: object, imports?: Array<{specifier: string}> }} args
 * @returns {Array<{kind: string, name: string, initialState: string|null, states: string[], line: number,
 *                  transitions: Array<{event: string, source: string, target: string|null, line: number}>}>}
 */
export function extractStateMachines({ language, root, imports = [] }) {
  const kinds = STATE_MACHINE_KINDS_BY_LANGUAGE[language];
  if (!kinds) return [];
  const machines = [];
  for (const kind of kinds) {
    try {
      machines.push(...STATE_MACHINE_RULES[kind]({ root, imports }));
    } catch {
      // A failing rule yields nothing for this blob.
    }
  }
  return machines.sort((a, b) => a.line - b.line);
}
