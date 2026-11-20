// Declared state machine extraction (STAPI-001, epic 20 FR-136): XState
// createMachine / Machine configurations (TS, JS, TSX) and Python
// `transitions` Machine(...) definitions, on fixtures in
// tests/fixtures/parse/stateMachines/. parseSource returns `stateMachines`:
//   { kind, name, initialState, states, line, transitions: [{ event, source, target, line }] }
// with nested XState states flattened to dotted paths, a wildcard source
// kept as '*', one transition per source of a multi-source transition, and
// non-literal parts of a definition skipped without failing the file.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { STATE_MACHINE_RULES, extractStateMachines } from '../../../../src/worker/parse/stateMachines/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/stateMachines');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
});

const parse = (language, text) => {
  const r = parseSource({ language, text, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r;
};

/** Transitions as [event, source, target, line]. */
const tx = (m) => m.transitions.map((t) => [t.event, t.source, t.target, t.line]);
const byName = (machines, name) => {
  const m = machines.find((x) => x.name === name);
  if (!m) throw new Error(`no machine named ${name}; got ${machines.map((x) => x.name).join(', ')}`);
  return m;
};

describe('state machine rules layout', () => {
  it('has one rule per kind under src/worker/parse/stateMachines/', () => {
    expect(Object.keys(STATE_MACHINE_RULES).sort()).toEqual(['transitions', 'xstate']);
  });

  it('returns nothing for languages without a rule', () => {
    expect(extractStateMachines({ language: 'go', root: null })).toEqual([]);
  });
});

describe('XState (TypeScript)', () => {
  const text = read('traffic.ts');
  let machines;
  let result;
  beforeAll(() => {
    result = parse('typescript', text);
    machines = result.stateMachines;
  });

  it('records each createMachine call with a literal config, in source order', () => {
    expect(machines.map((m) => m.name)).toEqual(['traffic', 'partial', 'fetch']);
    expect(machines.every((m) => m.kind === 'xstate')).toBe(true);
  });

  it('records the machine id, initial state and line', () => {
    const m = byName(machines, 'traffic');
    expect(m.initialState).toBe('green');
    expect(m.line).toBe(lineOf(text, 'export const trafficMachine'));
  });

  it('flattens nested states to dotted paths in source order', () => {
    expect(byName(machines, 'traffic').states).toEqual([
      'green',
      'yellow',
      'red',
      'red.walk',
      'red.wait',
      'red.stop',
      'red.blinking',
    ]);
  });

  it('records each `on` transition with source, resolved target and line', () => {
    expect(tx(byName(machines, 'traffic'))).toEqual([
      ['POWER_OUTAGE', '*', 'red.blinking', lineOf(text, 'POWER_OUTAGE')],
      ['TIMER', 'green', 'yellow', lineOf(text, "TIMER: 'yellow'")],
      ['TIMER', 'yellow', 'red', lineOf(text, "target: 'red'")],
      ['PED_COUNTDOWN', 'red.walk', 'red.wait', lineOf(text, 'walk: { on')],
      ['PED_COUNTDOWN', 'red.wait', 'red.stop', lineOf(text, 'wait: { on')],
      ['TIMER', 'red', 'green', lineOf(text, "RESET: '#redStop'")],
      ['RESET', 'red', 'red.stop', lineOf(text, "RESET: '#redStop'")],
    ]);
  });

  it('skips a machine whose config is a variable, without failing the file', () => {
    expect(machines.find((m) => m.name === 'fromVariable')).toBeUndefined();
    expect(result.status).toBe('parsed');
    expect(machines.map((m) => m.name)).toContain('fetch'); // machines after it are still read
  });

  it('skips spreads, computed event keys, call results and variable targets but keeps the literal parts', () => {
    const m = byName(machines, 'partial');
    expect(m.initialState).toBe('idle');
    expect(m.states).toEqual(['idle', 'running', 'paused']);
    expect(tx(m)).toEqual([['START', 'idle', 'running', lineOf(text, "START: 'running'")]]);
  });

  it('reads setup(...).createMachine(...) (XState v5)', () => {
    const m = byName(machines, 'fetch');
    expect(m.states).toEqual(['idle', 'loading']);
    expect(tx(m).map((t) => t.slice(0, 3))).toEqual([
      ['FETCH', 'idle', 'loading'],
      ['DONE', 'loading', 'idle'],
    ]);
  });
});

describe('XState (JavaScript)', () => {
  const text = read('door.js');
  let machines;
  beforeAll(() => {
    machines = parse('javascript', text).stateMachines;
  });

  it('reads Machine(...) from xstate, named after its variable when it has no id', () => {
    expect(machines.map((m) => [m.kind, m.name, m.initialState])).toEqual([['xstate', 'doorMachine', 'closed']]);
    expect(machines[0].states).toEqual(['closed', 'locked', 'opened']);
    expect(machines[0].line).toBe(lineOf(text, 'const doorMachine'));
  });

  it('records each guarded alternative and a targetless transition (target null)', () => {
    expect(tx(machines[0])).toEqual([
      ['OPEN', 'closed', 'opened', lineOf(text, "target: 'opened'")],
      ['OPEN', 'closed', 'locked', lineOf(text, "{ target: 'locked' }")],
      ['LOCK', 'closed', 'locked', lineOf(text, "LOCK: 'locked'")],
      ['UNLOCK', 'locked', 'closed', lineOf(text, 'UNLOCK')],
      ['CLOSE', 'opened', 'closed', lineOf(text, 'KNOCK')],
      ['KNOCK', 'opened', null, lineOf(text, 'KNOCK')],
    ]);
  });

  it('ignores Machine(...) in a file that does not import xstate', () => {
    const other = "function Machine(c) { return c; }\nconst m = Machine({ initial: 'a', states: { a: {} } });\n";
    expect(parse('javascript', other).stateMachines).toEqual([]);
  });
});

describe('Python transitions', () => {
  const text = read('order.py');
  let machines;
  beforeAll(() => {
    machines = parse('python', text).stateMachines;
  });

  it('records each Machine(...) call, named by name=, the model class or the variable', () => {
    expect(machines.map((m) => [m.kind, m.name, m.initialState, m.line])).toEqual([
      ['transitions', 'Order', 'new', lineOf(text, 'self.machine = Machine(')],
      ['transitions', 'Document', 'draft', lineOf(text, 'doc_machine = ')],
      ['transitions', 'switch', 'off', lineOf(text, 'switch = ')],
    ]);
  });

  it('reads the states list, including dict states', () => {
    expect(byName(machines, 'Order').states).toEqual(['new', 'paid', 'shipped', 'cancelled']);
  });

  it('reads list-of-lists and list-of-dicts transitions with wildcard and multi-source', () => {
    expect(tx(byName(machines, 'Order'))).toEqual([
      ['pay', 'new', 'paid', lineOf(text, "['pay'")],
      ['ship', 'paid', 'shipped', lineOf(text, "['ship'")],
      ['cancel', '*', 'cancelled', lineOf(text, "['cancel'")],
      ['refund', 'paid', 'cancelled', lineOf(text, "'refund'")],
      ['refund', 'shipped', 'cancelled', lineOf(text, "'refund'")],
      ['touch', 'paid', null, lineOf(text, "'touch'")],
      ['retry', 'new', 'new', lineOf(text, "'retry'")],
    ]);
  });

  it('skips non-literal states, call results and variable sources without failing the file', () => {
    const doc = byName(machines, 'Document');
    expect(doc.states).toEqual([]);
    expect(tx(doc)).toEqual([['submit', 'draft', 'review', lineOf(text, "dict(trigger='submit'")]]);
  });

  it('reads positional states, initial and transitions', () => {
    const m = byName(machines, 'switch');
    expect(m.states).toEqual(['off', 'on']);
    expect(tx(m).map((t) => t.slice(0, 3))).toEqual([
      ['toggle', 'off', 'on'],
      ['toggle', 'on', 'off'],
    ]);
  });

  it('ignores Machine(...) in a file that does not import transitions', () => {
    const other = "class Machine:\n    pass\n\nm = Machine(states=['a'], initial='a')\n";
    expect(parse('python', other).stateMachines).toEqual([]);
  });
});
