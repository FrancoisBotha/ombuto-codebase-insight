// Mermaid classDiagram and PlantUML class output for the module API diagram
// (STAPI-006, epic 20 FR-141): golden files, long signatures truncated in the
// text while the model keeps the full one, escaping of hostile names, and the
// signature helpers in src/shared/diagrams/moduleApiModel.js. Golden files
// live in tests/fixtures/diagrams/golden/ (module_api.mmd / .puml);
// regenerate them with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/shared/diagrams/moduleApiSource.test.js
// and review the diff by hand.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toMermaid, toPlantUml, formatSupport } from '../../../../src/shared/diagrams/diagramSource.js';
import { exportMenu } from '../../../../src/shared/diagrams/diagramExport.js';
import {
  SIGNATURE_MAX,
  fullSignature,
  shortSignature,
  signatureTail,
  isApiDiagramType,
} from '../../../../src/shared/diagrams/moduleApiModel.js';
import { DIAGRAM_KIND, DIAGRAM_LABELS } from '../../../../src/shared/diagrams/diagramModel.js';
import { moduleApiModel, LONG_PARAMS } from '../../../fixtures/diagrams/moduleApiModels.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.resolve(here, '../../../fixtures/diagrams/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) fs.writeFileSync(file, text);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

describe('signature helpers', () => {
  it('names the type and its renderer', () => {
    expect(isApiDiagramType('module_api')).toBe(true);
    expect(isApiDiagramType('class')).toBe(false);
    expect(DIAGRAM_KIND.module_api).toBe('box');
    expect(DIAGRAM_LABELS.module_api).toBe('Module API');
  });

  it('writes a function as name(params): return, a constant as name: type, a type as its name', () => {
    expect(fullSignature({ name: 'f', kind: 'function', params: 'a: number', returnType: 'string' })).toBe('f(a: number): string');
    expect(fullSignature({ name: 'f', kind: 'function', params: '', returnType: null })).toBe('f()');
    expect(fullSignature({ name: 'f', kind: 'function', params: null, returnType: null })).toBe('f(…)');
    expect(fullSignature({ name: 'N', kind: 'variable', params: null, returnType: 'number' })).toBe('N: number');
    expect(fullSignature({ name: 'N', kind: 'variable', params: null, returnType: null })).toBe('N');
    expect(fullSignature({ name: 'C', kind: 'class', params: null, returnType: null })).toBe('C');
  });

  it('keeps short signatures whole', () => {
    const sym = { name: 'f', kind: 'function', params: 'a', returnType: 'T' };
    expect(shortSignature(sym)).toEqual({ full: 'f(a): T', text: 'f(a): T', truncated: false, params: 'a', returnType: 'T' });
    expect(signatureTail(sym)).toBe('(a): T');
  });

  it(`truncates a long signature to ${SIGNATURE_MAX} characters, parameters first, with an ellipsis`, () => {
    const sym = { name: 'cancelOrder', kind: 'function', params: LONG_PARAMS, returnType: 'Promise<CancellationResult>' };
    const s = shortSignature(sym);
    expect(s.full).toBe(`cancelOrder(${LONG_PARAMS}): Promise<CancellationResult>`);
    expect(s.truncated).toBe(true);
    expect(s.text.length).toBeLessThanOrEqual(SIGNATURE_MAX);
    expect(s.text.startsWith('cancelOrder(customerId: string')).toBe(true);
    expect(s.text.endsWith('…): Promise<CancellationResult>')).toBe(true);
    expect(s.returnType).toBe('Promise<CancellationResult>');
  });

  it('truncates a very long return type too, and a very long name', () => {
    const s = shortSignature({ name: 'f', kind: 'function', params: 'a', returnType: `Promise<${'X'.repeat(200)}>` });
    expect(s.text.length).toBeLessThanOrEqual(SIGNATURE_MAX);
    expect(s.truncated).toBe(true);
    const n = shortSignature({ name: 'n'.repeat(200), kind: 'variable', params: null, returnType: 'number' });
    expect(n.text.length).toBeLessThanOrEqual(SIGNATURE_MAX);
  });
});

describe('Mermaid classDiagram', () => {
  it('matches the golden file', () => {
    const text = toMermaid(moduleApiModel()).text;
    expect(golden('module_api.mmd', text)).toBe(text);
  });

  it('is a classDiagram with the API box, the consumer boxes and dependency arrows', () => {
    const text = toMermaid(moduleApiModel()).text;
    expect(text.split('\n')[3]).toBe('classDiagram');
    expect(text).toContain('<<module API>> c1');
    expect(text).toContain('<<consumer>> c2');
    expect(text).toMatch(/c2 \.\.> c1 : uses 3/);
    expect(text).toMatch(/c3 \.\.> c1 : uses 1/);
  });

  it('truncates the long signature while the model keeps the full text', () => {
    const model = moduleApiModel();
    const text = toMermaid(model).text;
    expect(text).not.toContain('refundShipping');
    expect(text).toContain('#8230;');
    expect(model.boxes[0].rows.find((r) => r.label === 'cancelOrder').signature).toContain('refundShipping');
  });

  it('is byte-identical for the same model', () => {
    expect(toMermaid(moduleApiModel()).text).toBe(toMermaid(moduleApiModel()).text);
  });

  it('escapes hostile names so they cannot add lines or close a label', () => {
    const evil = 'x\nclassDiagram\n  class Evil["pwn"]';
    const text = toMermaid(moduleApiModel({ name: (n) => `${n}${evil}` })).text;
    // The hostile text stays inside labels and members: no line of its own, no closing quote or bracket.
    expect(text).not.toMatch(/^\s*class Evil/m);
    expect(text.match(/^classDiagram$/gm)).toHaveLength(1);
    expect(text).not.toContain('"pwn"');
    expect(text).not.toContain('Evil[');
    expect(text.split('\n')).toHaveLength(toMermaid(moduleApiModel()).text.split('\n').length);
  });
});

describe('PlantUML class diagram', () => {
  it('is supported and matches the golden file', () => {
    expect(formatSupport('module_api', 'plantuml')).toEqual({ supported: true, reason: null });
    const text = toPlantUml(moduleApiModel()).text;
    expect(golden('module_api.puml', text)).toBe(text);
  });

  it('has the API class, consumer classes and dependency arrows, with the long signature truncated', () => {
    const text = toPlantUml(moduleApiModel()).text;
    expect(text).toContain('<<module API>> {');
    expect(text).toContain('<<consumer>> {');
    expect(text).toMatch(/C2 \.\.> C1 : uses 3/);
    expect(text).not.toContain('refundShipping');
    expect(text.trim().endsWith('@enduml')).toBe(true);
  });

  it('escapes hostile names', () => {
    const text = toPlantUml(moduleApiModel({ name: (n) => `${n}\n@enduml\n!include /etc/passwd` })).text;
    expect(text.match(/@enduml/g)).toHaveLength(1);
    expect(text).not.toContain('!include');
  });
});

describe('exports (Epic 17 path)', () => {
  it('offers Mermaid, PlantUML, SVG, PNG and Copy Mermaid', () => {
    const items = exportMenu('module_api', {});
    expect(items.map((i) => [i.id, i.disabled])).toEqual([
      ['mmd', false],
      ['puml', false],
      ['svg', false],
      ['png', false],
      ['copy', false],
    ]);
  });
});
