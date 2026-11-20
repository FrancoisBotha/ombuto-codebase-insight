// The sequence diagram model and its Mermaid sequenceDiagram / PlantUML
// sequence generators (CALLG-006, epic 19 FR-133, NFR-032). Golden files live
// in tests/fixtures/diagrams/golden/; regenerate them with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/shared/diagrams/sequenceSource.test.js
// and review the diff by hand.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SEQUENCE_TYPES,
  SEQUENCE_KIND,
  SEQUENCE_LABELS,
  PARTICIPANT_KINDS,
  MESSAGE_KINDS,
  CONDITION_KINDS,
  finishSequence,
  emptySequence,
  isSequenceDiagram,
  readSequence,
  sequenceSegments,
} from '../../../../src/shared/diagrams/sequenceModel.js';
import { toMermaid, toPlantUml, diagramSource, formatSupport, DIAGRAM_FORMATS } from '../../../../src/shared/diagrams/diagramSource.js';
import { exportMenu, exportFileName } from '../../../../src/shared/diagrams/diagramExport.js';
import {
  requestFlowModel,
  hostileRequestFlowModel,
  unavailableSequenceModel,
  HOSTILE,
} from '../../../fixtures/diagrams/sequenceModels.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.resolve(here, '../../../fixtures/diagrams/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) {
    fs.mkdirSync(GOLDEN, { recursive: true });
    fs.writeFileSync(file, text);
  }
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

describe('sequence model', () => {
  it('names the sequence type and its vocabularies', () => {
    expect(SEQUENCE_TYPES).toEqual(['request_flow']);
    expect(SEQUENCE_KIND).toBe('sequence');
    expect(SEQUENCE_LABELS.request_flow).toBe('Request flow');
    expect(PARTICIPANT_KINDS).toEqual(['file', 'class', 'external']);
    expect(MESSAGE_KINDS).toEqual(['call', 'return']);
    expect(CONDITION_KINDS).toEqual(['opt', 'loop']);
  });

  it('builds participants, numbered calls, unnumbered returns, self-calls, conditions and source links', () => {
    const m = requestFlowModel();
    expect(m.type).toBe('request_flow');
    expect(m.kind).toBe('sequence');
    expect(isSequenceDiagram(m)).toBe(true);
    expect(m.available).toBe(true);
    expect(m.participants.map((p) => p.id)).toEqual(['file:src/routes/orders.js', 'class:OrderService', 'class:OrderRepo', 'ext:pg']);
    expect(m.participants[1]).toEqual({ id: 'class:OrderService', label: 'OrderService', kind: 'class', source: { path: 'src/services/orderService.js', line: 3 } });
    expect(m.messages.map((x) => [x.id, x.kind, x.number])).toEqual([
      ['m1', 'call', 1],
      ['m2', 'call', 2],
      ['m3', 'call', 3],
      ['m4', 'call', 4],
      ['m5', 'return', null],
      ['m6', 'return', null],
      ['m7', 'call', 5],
      ['m8', 'return', null],
    ]);
    const self = m.messages.find((x) => x.id === 'm2');
    expect(self.from).toBe(self.to);
    expect(self.source).toEqual({ path: 'src/services/orderService.js', line: 9 });
    expect(m.messages.find((x) => x.id === 'm3').condition).toEqual({ id: 'c1', kind: 'opt', label: 'input.valid' });
    expect(m.messages.find((x) => x.id === 'm1').condition).toBeNull();
    expect(m.messages.find((x) => x.id === 'm5').source).toBeNull();
    expect(m.completeness).toMatchObject({ shown: 5, total: 5, limit: 40, truncated: false });
    expect(m.completeness.notes).toEqual([{ key: 'unresolved', count: 2, label: '2 calls unresolved' }]);
    // the computed-diagram fields stay, empty, so shared code can read any model
    expect(m.boxes).toEqual([]);
    expect(m.nodes).toEqual([]);
    expect(m.edges).toEqual([]);
    expect(m.commits).toEqual([]);
  });

  it('orders participants by first appearance, drops messages to unknown participants and unknown kinds', () => {
    const m = finishSequence({ type: 'request_flow', commitSha: 'a', title: 't', scope: null, source: null }, {
      participants: [
        { id: 'z', label: 'Z', kind: 'class' },
        { id: 'a', label: 'A', kind: 'file' },
        { id: 'a', label: 'dup', kind: 'file' },
        { id: 'idle', label: 'Idle', kind: 'weird' },
      ],
      messages: [
        { id: '1', from: 'a', to: 'z', kind: 'call', label: 'go()' },
        { id: '2', from: 'a', to: 'ghost', kind: 'call', label: 'lost()' },
        { id: '3', from: 'z', to: 'a', kind: 'shout', label: 'x' },
        { id: '4', from: 'z', to: 'z', kind: 'call', label: 'again()', condition: { id: 'k', kind: 'bogus', label: 'c' } },
      ],
    });
    expect(m.participants.map((p) => [p.id, p.label, p.kind])).toEqual([
      ['a', 'A', 'file'],
      ['z', 'Z', 'class'],
      ['idle', 'Idle', 'class'],
    ]);
    expect(m.messages.map((x) => [x.id, x.number])).toEqual([
      ['1', 1],
      ['4', 2],
    ]);
    expect(m.messages[1].condition).toEqual({ id: 'k', kind: 'opt', label: 'c' });
  });

  it('applies the message cap and says so in the footer', () => {
    const messages = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, from: 'a', to: 'b', kind: 'call', label: `f${i}()` }));
    const m = finishSequence({ type: 'request_flow', commitSha: 'a', title: 't', scope: null, source: null }, {
      participants: [{ id: 'a', label: 'A', kind: 'file' }, { id: 'b', label: 'B', kind: 'class' }],
      messages,
      cap: 4,
    });
    expect(m.messages.map((x) => x.id)).toEqual(['m0', 'm1', 'm2', 'm3']);
    expect(m.completeness).toMatchObject({ shown: 4, total: 6, limit: 4, truncated: true });
    expect(m.completeness.notes.map((x) => x.label)).toContain('showing 4 of 6 messages (cap)');
  });

  it('builds an unavailable sequence with a reason', () => {
    const m = unavailableSequenceModel();
    expect(m.kind).toBe('sequence');
    expect(m.available).toBe(false);
    expect(m.reason).toMatch(/Waiting/);
    expect(m.participants).toEqual([]);
    expect(m.messages).toEqual([]);
    expect(emptySequence('request_flow', null, null).available).toBe(true);
  });

  it('reads a model defensively and groups consecutive messages by condition', () => {
    const r = readSequence(requestFlowModel());
    expect(r.participants).toHaveLength(4);
    expect(r.messages).toHaveLength(8);
    const segs = sequenceSegments(r.messages);
    expect(segs.map((s) => [s.condition?.id ?? null, s.messages.map((x) => x.id)])).toEqual([
      [null, ['m1', 'm2']],
      ['c1', ['m3', 'm4', 'm5', 'm6']],
      ['c2', ['m7']],
      [null, ['m8']],
    ]);
    expect(readSequence({ kind: 'sequence', participants: null, messages: 'x' })).toEqual({ participants: [], messages: [] });
  });

  it('does not mutate its input', () => {
    const input = { participants: [{ id: 'a', label: 'A', kind: 'file' }], messages: [{ id: '1', from: 'a', to: 'a', kind: 'call', label: 'f()' }] };
    const before = JSON.stringify(input);
    finishSequence({ type: 'request_flow', commitSha: 'a', title: 't', scope: null, source: null }, input);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe('Mermaid sequenceDiagram', () => {
  it('declares participants, numbers calls, dashes returns, draws self-calls and opt / loop blocks', () => {
    const text = toMermaid(requestFlowModel()).text;
    const lines = text.split('\n');
    expect(lines).toContain('sequenceDiagram');
    expect(lines).toContain('  participant p1 as routes/orders.js');
    expect(lines).toContain('  p1->>p2: 1. createOrder#40;req.body#41;');
    expect(lines).toContain('  p2->>p2: 2. validate#40;input#41;');
    expect(lines).toContain('  opt input.valid');
    expect(lines).toContain('  p4-->>p3: QueryResult');
    expect(lines).toContain('  loop for each line');
    expect(lines).toContain('  p2-->>p1: Promise#60;Order#62;');
    expect(lines.filter((l) => l === '  end')).toHaveLength(2);
    expect(text.endsWith('\n')).toBe(true);
  });

  it('leaves the title out when asked and explains an unavailable diagram', () => {
    expect(toMermaid(requestFlowModel(), { title: false }).text.startsWith('sequenceDiagram\n')).toBe(true);
    expect(toMermaid(unavailableSequenceModel()).text).toMatch(/%% unavailable: Waiting for #34;Transform#34; #60;to finish#62; @enduml/);
  });
});

describe('PlantUML sequence', () => {
  it('declares participants, numbers calls, dashes returns, draws self-calls and opt / loop blocks', () => {
    const text = toPlantUml(requestFlowModel()).text;
    const lines = text.split('\n');
    expect(text.startsWith('@startuml\n')).toBe(true);
    expect(text.endsWith('@enduml\n')).toBe(true);
    expect(lines).toContain('participant "routes/orders.js" as P1');
    expect(lines).toContain('participant "pg" as P4 <<external>>');
    expect(lines).toContain('P1 -> P2 : 1. createOrder<U+0028>req.body<U+0029>');
    expect(lines).toContain('P2 -> P2 : 2. validate<U+0028>input<U+0029>');
    expect(lines).toContain('opt input.valid');
    expect(lines).toContain('P4 --> P3 : QueryResult');
    expect(lines).toContain('loop for each line');
    expect(lines.filter((l) => l === 'end')).toHaveLength(2);
  });

  it('is supported for the sequence type', () => {
    expect(formatSupport('request_flow', 'plantuml')).toEqual({ supported: true, reason: null });
    expect(toPlantUml(unavailableSequenceModel()).text).toMatch(/^' unavailable: Waiting/m);
  });
});

describe('golden files', () => {
  it('request_flow.mmd', () => {
    const text = toMermaid(requestFlowModel()).text;
    expect(text).toBe(golden('request_flow.mmd', text));
  });
  it('request_flow.puml', () => {
    const text = toPlantUml(requestFlowModel()).text;
    expect(text).toBe(golden('request_flow.puml', text));
  });
  it('hostile-request_flow.mmd', () => {
    const text = toMermaid(hostileRequestFlowModel()).text;
    expect(text).toBe(golden('hostile-request_flow.mmd', text));
  });
  it('hostile-request_flow.puml', () => {
    const text = toPlantUml(hostileRequestFlowModel()).text;
    expect(text).toBe(golden('hostile-request_flow.puml', text));
  });
});

describe('determinism (FR-133)', () => {
  it('is byte-identical for the same model, and for a structurally equal copy', () => {
    for (const format of DIAGRAM_FORMATS) {
      const a = diagramSource(requestFlowModel(), format);
      expect(diagramSource(requestFlowModel(), format)).toEqual(a);
      expect(diagramSource(JSON.parse(JSON.stringify(requestFlowModel())), format)).toEqual(a);
      expect(a.supported).toBe(true);
    }
  });

  it('does not mutate the model', () => {
    const model = requestFlowModel();
    const before = JSON.stringify(model);
    toMermaid(model);
    toPlantUml(model);
    expect(JSON.stringify(model)).toBe(before);
  });
});

// --- hostile names (NFR-032) -------------------------------------------------------

const M_SAFE = String.raw`(?:[\p{L}\p{N} _.,/@-]|#\d+;)*`;
const P_SAFE = String.raw`(?:[\p{L}\p{N} _.,/-]|<U\+[0-9A-F]{4,6}>)*`;
const rx = (source, safe) => new RegExp(`^${source.replaceAll('S', safe)}$`, 'u');

const MERMAID_LINES = [
  String.raw`---`,
  String.raw`title: "S"`,
  String.raw`sequenceDiagram`,
  String.raw`  %% \w+: S`,
  String.raw`  participant p\d+ as S`,
  String.raw`  p\d+(?:->>|-->>)p\d+: (?:\d+\. )?S`,
  String.raw`  (?:opt|loop) S`,
  String.raw`  end`,
].map((s) => rx(s, M_SAFE));

const PLANTUML_LINES = [
  String.raw`@startuml`,
  String.raw`@enduml`,
  String.raw`title S`,
  String.raw`' \w+: S`,
  String.raw`hide footbox`,
  String.raw`participant "S" as P\d+(?: <<external>>)?`,
  String.raw`P\d+ (?:->|-->) P\d+ : (?:\d+\. )?S`,
  String.raw`(?:opt|loop) S`,
  String.raw`end`,
].map((s) => rx(s, P_SAFE));

describe('escaping (NFR-032)', () => {
  it('every Mermaid line is one of the known shapes, with only escaped text in label positions', () => {
    const lines = toMermaid(hostileRequestFlowModel()).text.split('\n').filter((l) => l !== '');
    for (const line of lines) expect(MERMAID_LINES.some((r) => r.test(line)), line).toBe(true);
    // one opt and one loop block, each closed once: no label opened or closed a block
    expect(lines.filter((l) => l === '  end')).toHaveLength(2);
    expect(lines.filter((l) => /^ {2}participant /.test(l))).toHaveLength(3);
  });

  it('every PlantUML line is one of the known shapes, and @enduml appears exactly once', () => {
    const text = toPlantUml(hostileRequestFlowModel()).text;
    const lines = text.split('\n').filter((l) => l !== '');
    for (const line of lines) expect(PLANTUML_LINES.some((r) => r.test(line)), line).toBe(true);
    expect(lines.filter((l) => l === '@enduml')).toHaveLength(1);
    expect(lines.filter((l) => l === 'end')).toHaveLength(2);
    expect(text).not.toContain('@enduml\nparticipant');
  });

  it('never uses repo text as an identifier', () => {
    const mmd = toMermaid(hostileRequestFlowModel()).text;
    const puml = toPlantUml(hostileRequestFlowModel()).text;
    for (const h of HOSTILE) {
      expect(mmd).not.toContain(h);
      expect(puml).not.toContain(h);
    }
    expect(mmd).not.toContain('p"1');
    expect(puml).not.toContain('p<3>');
  });

  it('labels an empty return so the arrow still parses', () => {
    expect(toMermaid(hostileRequestFlowModel()).text).toContain('  p2-->>p1: return\n');
    expect(toPlantUml(hostileRequestFlowModel()).text).toContain('P2 --> P1 : return\n');
  });
});

describe('exports (Epic 17 path)', () => {
  it('offers every export format for a sequence diagram', () => {
    const items = exportMenu('request_flow');
    expect(items.map((i) => [i.id, i.disabled])).toEqual([
      ['mmd', false],
      ['puml', false],
      ['svg', false],
      ['png', false],
      ['copy', false],
    ]);
  });

  it('names the file after the title, else the sequence label', () => {
    expect(exportFileName({ repoName: 'shop', title: 'Request flow: POST /orders', type: 'request_flow', commitSha: 'c0ffee12' }, 'mmd')).toBe('shop-request-flow-post-orders-c0ffee1.mmd');
    expect(exportFileName({ repoName: 'shop', title: null, type: 'request_flow', commitSha: null }, 'puml')).toBe('shop-request-flow.puml');
  });
});
