// AIDIAG-008 (epic 18, NFR-036): exports of AI-assisted diagrams carry an
// AI-assisted header comment in .mmd and .puml naming the provider, model and
// commit. The body is still written by the Epic 17 generators from the
// validated JSON the model returned; the model never writes Mermaid or
// PlantUML. Computed diagrams export exactly as before.
//
// Golden files live in tests/fixtures/diagrams/golden/ (ai-*.mmd / .puml);
// regenerate with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/shared/diagrams/aiMarker.test.js
// and review the diff by hand.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  aiAssistedInfo,
  aiMarkerText,
  aiHeaderLines,
  withAiHeader,
  exportSource,
  AI_HEADER_LINE_COUNT,
} from '../../../../src/shared/diagrams/aiMarker.js';
import { toMermaid, toPlantUml } from '../../../../src/shared/diagrams/diagramSource.js';
import { MODELS, HOSTILE, HOSTILE_MODELS, moduleGraphModel, hostileModuleGraphModel } from '../../../fixtures/diagrams/models.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.resolve(here, '../../../fixtures/diagrams/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) fs.writeFileSync(file, text);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

const AI = { provider: 'Ollama', model: 'llama3.2-3b', commit: 'c0ffee1234567890abcdef1234567890abcdef12' };
const ai = (model, marker = AI) => ({ ...model, aiAssisted: marker });

/** Every hostile string in every marker field, rotated so each field sees each string. */
const hostileMarkers = HOSTILE.map((h, i) => ({
  provider: h,
  model: HOSTILE[(i + 1) % HOSTILE.length],
  commit: HOSTILE[(i + 2) % HOSTILE.length],
}));

const MERMAID_HEADER = /^(%%|#) /;
const PLANTUML_HEADER = /^' /;

/** Splits exported text into its header block and the generator text after it. */
function split(text, format, model) {
  const lines = text.split('\n');
  if (format === 'plantuml') {
    return { header: lines.slice(0, AI_HEADER_LINE_COUNT), body: lines.slice(AI_HEADER_LINE_COUNT).join('\n') };
  }
  const gen = toMermaid(model).text;
  if (gen.startsWith('---\n')) {
    // header sits as YAML comments right after the opening front-matter fence
    const header = lines.slice(1, 1 + AI_HEADER_LINE_COUNT);
    return { header, body: [lines[0], ...lines.slice(1 + AI_HEADER_LINE_COUNT)].join('\n') };
  }
  return { header: lines.slice(0, AI_HEADER_LINE_COUNT), body: lines.slice(AI_HEADER_LINE_COUNT).join('\n') };
}

describe('aiAssistedInfo', () => {
  it('is null for computed diagrams', () => {
    for (const make of Object.values(MODELS)) expect(aiAssistedInfo(make())).toBeNull();
    expect(aiAssistedInfo(null)).toBeNull();
    expect(aiAssistedInfo({ ...moduleGraphModel(), aiAssisted: null })).toBeNull();
    expect(aiAssistedInfo({ ...moduleGraphModel(), aiAssisted: false })).toBeNull();
  });

  it('names provider, model and commit, falling back to the diagram commit', () => {
    expect(aiAssistedInfo(ai(moduleGraphModel()))).toEqual({ provider: 'Ollama', model: 'llama3.2-3b', commit: AI.commit });
    const m = { ...moduleGraphModel(), commitSha: 'abc1234', aiAssisted: { provider: 'OpenAI', model: 'gpt-4o' } };
    expect(aiAssistedInfo(m)).toEqual({ provider: 'OpenAI', model: 'gpt-4o', commit: 'abc1234' });
  });

  it('reduces every field to one line of plain text', () => {
    const info = aiAssistedInfo(ai(moduleGraphModel(), { provider: 'a\nb', model: 'x\r\n@enduml', commit: '‮abc\u0000' }));
    for (const v of Object.values(info)) expect(v).not.toMatch(/[\r\n\u0000‮]/);
    expect(aiMarkerText(info)).toBe('AI-assisted diagram · Provider: a b · Model: x @enduml · Commit: abc');
  });
});

describe('header comment in .mmd and .puml (criterion 1)', () => {
  it('starts a Mermaid export with %% comments naming AI-assisted, provider, model and commit', () => {
    const m = ai(moduleGraphModel());
    const text = exportSource(m, 'mermaid', { title: false });
    const lines = text.split('\n');
    expect(lines[0]).toBe('%% AI-assisted diagram');
    expect(lines.slice(0, AI_HEADER_LINE_COUNT).every((l) => l.startsWith('%% '))).toBe(true);
    const header = lines.slice(0, AI_HEADER_LINE_COUNT).join('\n');
    expect(header).toContain('Provider: Ollama');
    expect(header).toContain('Model: llama3.2-3b');
    expect(header).toContain(`Commit: ${AI.commit}`);
  });

  it('keeps Mermaid front matter first and puts the header in it as YAML comments', () => {
    const m = ai(moduleGraphModel());
    const text = exportSource(m, 'mermaid');
    const lines = text.split('\n');
    expect(lines[0]).toBe('---');
    expect(lines[1]).toBe('# AI-assisted diagram');
    expect(lines.slice(1, 1 + AI_HEADER_LINE_COUNT).every((l) => l.startsWith('# '))).toBe(true);
    expect(text).toContain('# Provider: Ollama');
    expect(text).toContain('# Model: llama3.2-3b');
    expect(text).toContain(`# Commit: ${AI.commit}`);
    expect(golden('ai-module_graph.mmd', text)).toBe(text);
  });

  it("starts a PlantUML export with ' comments before @startuml", () => {
    const m = ai(moduleGraphModel());
    const text = exportSource(m, 'plantuml');
    const lines = text.split('\n');
    expect(lines[0]).toBe("' AI-assisted diagram");
    expect(lines.slice(0, AI_HEADER_LINE_COUNT).every((l) => l.startsWith("' "))).toBe(true);
    expect(lines[AI_HEADER_LINE_COUNT]).toBe('@startuml');
    expect(text).toContain("' Provider: Ollama");
    expect(text).toContain("' Model: llama3.2-3b");
    expect(text).toContain(`' Commit: ${AI.commit}`);
    expect(golden('ai-module_graph.puml', text)).toBe(text);
  });

  it('withAiHeader leaves computed text alone and marks AI text', () => {
    const computed = moduleGraphModel();
    const t = toMermaid(computed).text;
    expect(withAiHeader(t, 'mermaid', computed)).toBe(t);
    expect(withAiHeader(t, 'mermaid', ai(computed))).not.toBe(t);
    expect(withAiHeader(null, 'mermaid', ai(computed))).toBeNull();
    expect(aiHeaderLines(aiAssistedInfo(ai(computed)), 'plantuml')).toHaveLength(AI_HEADER_LINE_COUNT);
  });
});

describe('computed diagram exports are unchanged (criterion 3)', () => {
  it.each(Object.keys(MODELS))('%s: exportSource equals the Epic 17 generator text', (type) => {
    const m = MODELS[type]();
    expect(exportSource(m, 'mermaid')).toBe(toMermaid(m).text);
    expect(exportSource(m, 'mermaid', { title: false })).toBe(toMermaid(m, { title: false }).text);
    const p = toPlantUml(m);
    expect(exportSource(m, 'plantuml')).toBe(p.supported ? p.text : null);
    expect(exportSource(m, 'mermaid')).not.toMatch(/AI-assisted/);
  });
});

describe('the Epic 17 generators write the text (criterion 4)', () => {
  it.each(Object.keys(MODELS))('%s: everything after the header is the generator output', (type) => {
    const m = ai(MODELS[type]());
    for (const format of ['mermaid', 'plantuml']) {
      const gen = format === 'mermaid' ? toMermaid(m) : toPlantUml(m);
      const text = exportSource(m, format);
      if (!gen.supported) {
        expect(text).toBeNull();
        continue;
      }
      const { body } = split(text, format, m);
      expect(body).toBe(gen.text);
    }
  });

  it('ignores any Mermaid or PlantUML text carried on the model', () => {
    const m = { ...ai(moduleGraphModel()), mermaid: 'flowchart LR\n  evil --> pwned\n', plantuml: '@startuml\nevil\n@enduml\n' };
    const mmd = exportSource(m, 'mermaid');
    const puml = exportSource(m, 'plantuml');
    expect(mmd).not.toContain('evil');
    expect(puml).not.toContain('evil');
    expect(split(mmd, 'mermaid', m).body).toBe(toMermaid(moduleGraphModel()).text);
  });
});

describe('hostile model labels (criterion 5)', () => {
  const HEADER_UNSAFE = /["'`<>[\]{}()|;:\\%$!&*=~\r\n]/;

  it.each(Object.keys(HOSTILE_MODELS))('%s: hostile labels and marker fields cannot break out of the header', (type) => {
    for (const marker of hostileMarkers) {
      const m = ai(HOSTILE_MODELS[type](), marker);
      for (const format of ['mermaid', 'plantuml']) {
        const gen = format === 'mermaid' ? toMermaid(m) : toPlantUml(m);
        const text = exportSource(m, format);
        if (!gen.supported) {
          expect(text).toBeNull();
          continue;
        }
        const { header, body } = split(text, format, m);
        // exactly the fixed number of header lines, each a single comment line
        expect(header).toHaveLength(AI_HEADER_LINE_COUNT);
        for (const line of header) {
          expect(line).toMatch(format === 'mermaid' ? MERMAID_HEADER : PLANTUML_HEADER);
          // the variable part after "Provider: " etc. holds only escaped text
          const value = line.replace(/^(%%|#|') (AI-assisted diagram|Provider: |Model: |Commit: |Structure traced from code\. Labels and grouping written by AI\. Check against source before sharing\.)/, '');
          // once the numeric character references are taken out, nothing unsafe is left
          const bare = format === 'mermaid' ? value.replace(/#\d+;/g, '') : value.replace(/<U\+[0-9A-F]{4,6}>/g, '');
          expect(bare).not.toMatch(HEADER_UNSAFE);
        }
        expect(header.join('\n')).not.toMatch(/%%\{|<script[\s>]/i);
        // '@' means nothing in Mermaid; PlantUML escapes it, so no '@enduml' can appear
        if (format === 'plantuml') expect(header.join('\n')).not.toContain('@');
        // the hostile labels are still escaped by the generator: body is byte-identical
        expect(body).toBe(gen.text);
        expect(body).not.toMatch(/<script[\s>]/i);
      }
    }
  });

  it('golden: hostile module graph with a hostile marker', () => {
    const m = ai(hostileModuleGraphModel(), hostileMarkers[0]);
    const mmd = exportSource(m, 'mermaid');
    const puml = exportSource(m, 'plantuml');
    expect(golden('ai-hostile-module_graph.mmd', mmd)).toBe(mmd);
    expect(golden('ai-hostile-module_graph.puml', puml)).toBe(puml);
  });

  it('decodes back to the cleaned marker text', () => {
    const m = ai(moduleGraphModel(), { provider: 'Acme "AI" <x>', model: 'llama3.2:3b', commit: 'abc' });
    const mmd = exportSource(m, 'mermaid', { title: false }).split('\n');
    const decoded = mmd[1].replace(/#(\d+);/g, (_m, cp) => String.fromCodePoint(Number(cp)));
    expect(decoded).toBe('%% Provider: Acme "AI" <x>');
    const puml = exportSource(m, 'plantuml').split('\n');
    const decodedP = puml[2].replace(/<U\+([0-9A-F]{4,6})>/g, (_m, cp) => String.fromCodePoint(parseInt(cp, 16)));
    expect(decodedP).toBe("' Model: llama3.2:3b");
  });
});
