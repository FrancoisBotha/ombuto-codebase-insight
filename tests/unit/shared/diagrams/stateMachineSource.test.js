// Mermaid stateDiagram-v2 and PlantUML state output for the state machine
// diagram (STAPI-004, epic 20 FR-138): golden files for a declared and an
// inferred machine, the start marker, labelled transitions, the "inferred"
// note, flagged states and escaping of hostile names; plus the model built by
// src/shared/diagrams/stateMachineModel.js. Golden files live in
// tests/fixtures/diagrams/golden/ (state_machine-declared / -inferred .mmd /
// .puml); regenerate them with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/shared/diagrams/stateMachineSource.test.js
// and review the diff by hand.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toMermaid, toPlantUml, formatSupport } from '../../../../src/shared/diagrams/diagramSource.js';
import { exportMenu } from '../../../../src/shared/diagrams/diagramExport.js';
import { DIAGRAM_KIND, DIAGRAM_LABELS } from '../../../../src/shared/diagrams/diagramModel.js';
import { isStateDiagramType, stateMachineParts } from '../../../../src/shared/diagrams/stateMachineModel.js';
import { declaredStateModel, inferredStateModel, declaredMachine, ORDER_FILE, SERVICE_FILE } from '../../../fixtures/diagrams/stateMachineModels.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.resolve(here, '../../../fixtures/diagrams/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) fs.writeFileSync(file, text);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

describe('state machine model', () => {
  it('names the type and its renderer', () => {
    expect(isStateDiagramType('state_machine')).toBe(true);
    expect(isStateDiagramType('test_map')).toBe(false);
    expect(DIAGRAM_KIND.state_machine).toBe('graph');
    expect(DIAGRAM_LABELS.state_machine).toBe('State machine');
  });

  it('has a start node, one node per state in declaration order and the initial edge', () => {
    const m = declaredStateModel();
    expect(m).toMatchObject({ type: 'state_machine', kind: 'graph', inferred: false, title: 'order state machine', source: ORDER_FILE });
    expect(m.nodes.map((n) => [n.id, n.kind])).toEqual([
      ['start', 'start'],
      ['state:pending', 'state'],
      ['state:paid', 'state'],
      ['state:shipped', 'state'],
      ['state:cancelled', 'state'],
      ['state:archived', 'state'],
    ]);
    expect(m.edges.find((e) => e.id === 'initial')).toMatchObject({ from: 'start', to: 'state:pending', kind: 'initial' });
  });

  it('labels each transition with its event and keeps its line', () => {
    const e = declaredStateModel().edges.find((x) => x.id === 'transition:1');
    expect(e).toMatchObject({ from: 'state:pending', to: 'state:paid', kind: 'transition', label: 'PAY', source: { path: ORDER_FILE, line: 7 } });
    expect(e.attrs).toMatchObject({ inferred: false, labelKind: 'event', internal: false });
  });

  it('flags isolated states and states with no incoming or no outgoing transitions', () => {
    const flags = Object.fromEntries(declaredStateModel().nodes.filter((n) => n.kind === 'state').map((n) => [n.label, n.attrs.flag]));
    expect(flags).toEqual({ pending: null, paid: null, shipped: 'no_outgoing', cancelled: 'no_outgoing', archived: 'isolated' });
    const notes = declaredStateModel().completeness.notes;
    expect(notes.map((n) => n.key)).toEqual(['isolated', 'no_outgoing']);
    expect(notes[0].label).toBe('1 state with no incoming or outgoing transitions');
  });

  it('marks an inferred machine, its states and transitions, and notes the assignment count', () => {
    const m = inferredStateModel();
    expect(m.inferred).toBe(true);
    expect(m.nodes.some((n) => n.kind === 'start')).toBe(false);
    expect(m.nodes.every((n) => n.attrs.inferred === true)).toBe(true);
    expect(m.edges.every((e) => e.attrs.inferred === true && e.attrs.labelKind === 'function')).toBe(true);
    expect(m.completeness.notes[0]).toEqual({ key: 'inferred', count: 4, label: 'inferred from 4 assignments' });
    expect(m.edges.find((e) => e.id === 'transition:1').source).toEqual({ path: SERVICE_FILE, line: 10 });
  });

  it('draws "any state" transitions from an any node and targetless ones as a loop', () => {
    const parts = stateMachineParts({ ...declaredMachine(), isolatedStates: [] }, [
      { transitionId: 1, sourceState: '*', targetState: 'pending', label: 'RESET', labelKind: 'event', path: ORDER_FILE, line: 20 },
      { transitionId: 2, sourceState: 'paid', targetState: null, label: 'PING', labelKind: 'event', path: ORDER_FILE, line: 21 },
    ]);
    expect(parts.nodes.find((n) => n.id === 'any')).toMatchObject({ kind: 'any', label: 'any state' });
    expect(parts.edges.find((e) => e.id === 'transition:1')).toMatchObject({ from: 'any', to: 'state:pending' });
    expect(parts.edges.find((e) => e.id === 'transition:2')).toMatchObject({ from: 'state:paid', to: 'state:paid', attrs: { internal: true } });
    // '*' leaves every state, so none is flagged as never left.
    expect(parts.nodes.filter((n) => n.attrs.flag === 'no_outgoing')).toEqual([]);
  });
});

describe('Mermaid stateDiagram-v2', () => {
  it('matches the golden file for a declared machine', () => {
    const text = toMermaid(declaredStateModel()).text;
    expect(golden('state_machine-declared.mmd', text)).toBe(text);
  });

  it('matches the golden file for an inferred machine', () => {
    const text = toMermaid(inferredStateModel()).text;
    expect(golden('state_machine-inferred.mmd', text)).toBe(text);
  });

  it('is a stateDiagram-v2 with [*] for the initial state and labelled transitions', () => {
    const text = toMermaid(declaredStateModel()).text;
    expect(text.split('\n')[3]).toBe('stateDiagram-v2');
    expect(text).toContain('  state "pending" as s1');
    expect(text).toContain('  [*] --> s1');
    expect(text).toContain('  s1 --> s2 : PAY');
    expect(text).not.toMatch(/note .* inferred/);
  });

  it('adds an "inferred" note to an inferred machine and leaves out [*] when the initial state is unknown', () => {
    const text = toMermaid(inferredStateModel()).text;
    expect(text).toMatch(/^ {2}note right of s\d+ : inferred from 4 assignments$/m);
    expect(text).not.toContain('[*]');
    // An unnamed (top-level) function leaves the transition unlabelled.
    expect(text).toMatch(/^ {2}s\d+ --> s\d+$/m);
  });

  it('flags isolated states with a class', () => {
    const text = toMermaid(declaredStateModel()).text;
    expect(text).toMatch(/classDef isolated /);
    expect(text).toContain('  class s5 isolated');
  });

  it('is byte-identical for the same model', () => {
    expect(toMermaid(declaredStateModel()).text).toBe(toMermaid(declaredStateModel()).text);
  });

  it('escapes hostile names so they cannot add lines or close a label', () => {
    const evil = (n) => `${n}"\n[*] --> pwn : x`;
    const text = toMermaid(declaredStateModel({ name: evil })).text;
    expect(text.match(/^stateDiagram-v2$/gm)).toHaveLength(1);
    expect(text).not.toMatch(/^\s*\[\*\] --> pwn/m);
    for (const line of text.split('\n').filter((l) => l.startsWith('  state '))) expect(line).toMatch(/^ {2}state "[^"]*" as s\d+$/);
    expect(text.split('\n')).toHaveLength(toMermaid(declaredStateModel()).text.split('\n').length);
  });
});

describe('PlantUML state diagram', () => {
  it('is supported and matches the golden files', () => {
    expect(formatSupport('state_machine', 'plantuml')).toEqual({ supported: true, reason: null });
    const declared = toPlantUml(declaredStateModel()).text;
    expect(golden('state_machine-declared.puml', declared)).toBe(declared);
    const inferred = toPlantUml(inferredStateModel()).text;
    expect(golden('state_machine-inferred.puml', inferred)).toBe(inferred);
  });

  it('has states, [*] for the initial state, labelled transitions and the flags', () => {
    const text = toPlantUml(declaredStateModel()).text;
    expect(text).toContain('state "pending" as S1');
    expect(text).toContain('[*] --> S1');
    expect(text).toContain('S1 --> S2 : PAY');
    expect(text).toContain('state "archived" as S5 <<isolated>>');
    expect(text.trim().endsWith('@enduml')).toBe(true);
  });

  it('draws inferred transitions dashed with an "inferred" note', () => {
    const text = toPlantUml(inferredStateModel()).text;
    expect(text).toMatch(/S\d+ -\[dashed\]-> S\d+ : pay/);
    expect(text).toMatch(/^note right of S\d+ : inferred from 4 assignments$/m);
  });

  it('escapes hostile names', () => {
    const text = toPlantUml(declaredStateModel({ name: (n) => `${n}\n@enduml\n!include /etc/passwd` })).text;
    expect(text.match(/@enduml/g)).toHaveLength(1);
    expect(text).not.toContain('!include');
  });
});

describe('exports (Epic 17 path)', () => {
  it('offers Mermaid, PlantUML, SVG, PNG and Copy Mermaid', () => {
    expect(exportMenu('state_machine', {}).map((i) => [i.id, i.disabled])).toEqual([
      ['mmd', false],
      ['puml', false],
      ['svg', false],
      ['png', false],
      ['copy', false],
    ]);
  });
});
