// Mermaid and PlantUML generation from the computed diagram models
// (CDIAG-008, FR-116, FR-117, NFR-032). Golden files live in
// tests/fixtures/diagrams/golden/; regenerate them with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/shared/diagrams/diagramSource.test.js
// and review the diff by hand.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  toMermaid,
  toPlantUml,
  diagramSource,
  formatSupport,
  DIAGRAM_FORMATS,
  FORMAT_EXTENSIONS,
} from '../../../../src/shared/diagrams/diagramSource.js';
import { DIAGRAM_TYPES } from '../../../../src/shared/diagrams/diagramModel.js';
import { MODELS, HOSTILE, HOSTILE_MODELS, unavailableModel } from '../../../fixtures/diagrams/models.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../../../..');
const GOLDEN = path.join(ROOT, 'tests/fixtures/diagrams/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

// The generators always emit LF and never a raw CR (escaping turns any CR in a
// name into a space). The golden files may be checked out with CRLF on a
// Windows machine with core.autocrlf=true, so normalise line endings on read.
function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) {
    fs.mkdirSync(GOLDEN, { recursive: true });
    fs.writeFileSync(file, text);
  }
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

const shuffle = (list) => [...list].reverse();
const shuffled = (model) => ({
  ...model,
  boxes: shuffle(model.boxes),
  nodes: shuffle(model.nodes),
  edges: shuffle(model.edges),
});

describe('formats', () => {
  it('names the two text formats and their file extensions', () => {
    expect(DIAGRAM_FORMATS).toEqual(['mermaid', 'plantuml']);
    expect(FORMAT_EXTENSIONS).toEqual({ mermaid: 'mmd', plantuml: 'puml' });
  });

  it('supports Mermaid for every type and PlantUML for every type but the git graph', () => {
    for (const type of DIAGRAM_TYPES) {
      expect(formatSupport(type, 'mermaid')).toEqual({ supported: true, reason: null });
      const p = formatSupport(type, 'plantuml');
      if (type === 'git_graph') {
        expect(p.supported).toBe(false);
        expect(p.reason).toMatch(/PlantUML has no git graph/);
      } else expect(p).toEqual({ supported: true, reason: null });
    }
  });

  it('rejects an unknown format', () => {
    expect(formatSupport('erd', 'dot').supported).toBe(false);
    expect(diagramSource(MODELS.erd(), 'dot').supported).toBe(false);
  });
});

describe('Mermaid', () => {
  it.each([
    ['erd', 'erDiagram'],
    ['class', 'classDiagram'],
    ['infra', 'flowchart LR'],
    ['module_graph', 'flowchart LR'],
    ['import_neighbourhood', 'flowchart LR'],
    ['cochange', 'flowchart LR'],
    ['package_tree', 'flowchart LR'],
    ['git_graph', 'gitGraph'],
  ])('emits %s as %s', (type, header) => {
    const out = toMermaid(MODELS[type]());
    expect(out.supported).toBe(true);
    expect(out.reason).toBeNull();
    expect(out.text.split('\n')).toContain(header);
    expect(out.text.endsWith('\n')).toBe(true);
  });

  it('honours the direction option for flowcharts', () => {
    expect(toMermaid(MODELS.module_graph(), { direction: 'TB' }).text).toContain('\nflowchart TB\n');
    expect(toMermaid(MODELS.module_graph(), { direction: 'sideways' }).text).toContain('\nflowchart LR\n');
  });

  it('leaves the title out when asked', () => {
    expect(toMermaid(MODELS.erd(), { title: false }).text.startsWith('erDiagram\n')).toBe(true);
  });

  it('says why an unavailable diagram is empty', () => {
    const text = toMermaid(unavailableModel()).text;
    expect(text).toContain('erDiagram');
    expect(text).toMatch(/%% unavailable: Waiting for #34;Transform#34; #60;to finish#62; @enduml/);
    expect(toPlantUml(unavailableModel()).text).toMatch(/^' unavailable: Waiting for <U\+0022>Transform<U\+0022> <U\+003C>to finish<U\+003E> <U\+0040>enduml$/m);
  });
});

describe('PlantUML', () => {
  it.each([
    ['erd', /^entity "/m],
    ['class', /^class "/m],
    ['infra', /^component "/m],
    ['module_graph', /^component "/m],
    ['import_neighbourhood', /^component "/m],
    ['cochange', /^component "/m],
    ['package_tree', /^component "/m],
  ])('emits %s', (type, shape) => {
    const out = toPlantUml(MODELS[type]());
    expect(out.supported).toBe(true);
    expect(out.text.startsWith('@startuml\n')).toBe(true);
    expect(out.text.endsWith('@enduml\n')).toBe(true);
    expect(out.text).toMatch(shape);
  });

  it('reports that the git graph has no PlantUML equivalent', () => {
    const out = toPlantUml(MODELS.git_graph());
    expect(out).toEqual({ supported: false, text: null, reason: formatSupport('git_graph', 'plantuml').reason });
    expect(diagramSource(MODELS.git_graph(), 'plantuml')).toEqual({ format: 'plantuml', extension: 'puml', ...out });
  });
});

describe('golden files', () => {
  for (const type of DIAGRAM_TYPES) {
    it(`${type}.mmd`, () => {
      const text = toMermaid(MODELS[type]()).text;
      expect(text).toBe(golden(`${type}.mmd`, text));
    });
    if (type !== 'git_graph') {
      it(`${type}.puml`, () => {
        const text = toPlantUml(MODELS[type]()).text;
        expect(text).toBe(golden(`${type}.puml`, text));
      });
    }
  }
  for (const type of Object.keys(HOSTILE_MODELS)) {
    it(`hostile-${type}.mmd`, () => {
      const text = toMermaid(HOSTILE_MODELS[type]()).text;
      expect(text).toBe(golden(`hostile-${type}.mmd`, text));
    });
    if (type !== 'git_graph') {
      it(`hostile-${type}.puml`, () => {
        const text = toPlantUml(HOSTILE_MODELS[type]()).text;
        expect(text).toBe(golden(`hostile-${type}.puml`, text));
      });
    }
  }
});

describe('determinism', () => {
  for (const type of DIAGRAM_TYPES) {
    it(`${type}: byte-identical for the same model and options, whatever the box, node and edge order`, () => {
      for (const format of DIAGRAM_FORMATS) {
        const a = diagramSource(MODELS[type](), format, { direction: 'TB' });
        const b = diagramSource(MODELS[type](), format, { direction: 'TB' });
        expect(b).toEqual(a);
        if (type !== 'git_graph') expect(diagramSource(shuffled(MODELS[type]()), format, { direction: 'TB' })).toEqual(a);
      }
    });
  }

  it('keeps rows in declaration order', () => {
    const text = toMermaid(MODELS.erd()).text;
    const order = ['id', 'user_id', 'total', 'created_at'].map((c) => text.indexOf(` ${c}`));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  it('does not mutate the model', () => {
    const model = MODELS.git_graph();
    const before = JSON.stringify(model);
    toMermaid(model);
    expect(JSON.stringify(model)).toBe(before);
  });
});

describe('git graph', () => {
  it('replays the history oldest first with branches and a merge', () => {
    const lines = toMermaid(MODELS.git_graph()).text.split('\n').map((l) => l.trim());
    const body = lines.slice(lines.indexOf('gitGraph') + 1).filter((l) => l && !l.startsWith('%%'));
    expect(body).toEqual([
      'commit id: "aaaaaaa"',
      'branch lane2',
      'checkout main',
      'commit id: "bbbbbbb"',
      'branch lane3',
      'checkout lane2',
      'commit id: "f1f1f1f"',
      'commit id: "f2f2f2f"',
      'checkout main',
      'merge lane2 id: "eeeeeee"',
      'checkout lane3',
      'commit id: "ddddddd"',
      'checkout main',
      'commit id: "ccccccc" tag: "main"',
    ]);
  });
});

// --- hostile names (NFR-032) -------------------------------------------------------

// What a label may contain once escaped: letters, digits, a few plain
// punctuation marks, and numeric character references.
const M_SAFE = String.raw`(?:[\p{L}\p{N} _.,/@-]|#\d+;)*`;
const P_SAFE = String.raw`(?:[\p{L}\p{N} _.,/@-]|<U\+[0-9A-F]{4,6}>)*`;
const rx = (source, safe) => new RegExp(`^${source.replaceAll('S', safe)}$`, 'u');

const MERMAID_LINES = [
  String.raw`---`,
  String.raw`title: "S"`,
  String.raw`erDiagram`,
  String.raw`classDiagram`,
  String.raw`gitGraph`,
  String.raw`flowchart (?:LR|TB)`,
  String.raw`  %% S`,
  String.raw`  %% \w+: S`,
  // erDiagram
  String.raw`  e\d+\["S"\] \{`,
  String.raw`    [A-Za-z_][A-Za-z0-9_]* [A-Za-z_][A-Za-z0-9_]*(?: (?:PK|FK|UK)(?:, (?:PK|FK|UK))*)?(?: "S")?`,
  String.raw`  \}`,
  String.raw`  e\d+ \}o--\|\| e\d+ : "S"`,
  // classDiagram
  String.raw`  class c\d+\["S"\]`,
  String.raw`  <<S>> c\d+`,
  String.raw`  c\d+ : [+\-#~]?S(?:\(\)(?: S)?)?`,
  String.raw`  c\d+ (?:<\|--|<\|\.\.|-->) c\d+`,
  // flowchart
  String.raw`  n\d+(?:\["S"\]|\(\["S"\]\)|\[\["S"\]\]|\[\("S"\)\])`,
  String.raw`  n\d+ (?:-->|-\.->|---|-\.-|==>)(?:\|"S"\|)? n\d+`,
  String.raw`  classDef [a-z]+ [a-z:#0-9,\-. ]+`,
  String.raw`  class n\d+(?:,n\d+)* [a-z]+`,
  // gitGraph
  String.raw`  commit id: "S"(?: tag: "S")?`,
  String.raw`  merge (?:main|lane\d+) id: "S"(?: tag: "S")?`,
  String.raw`  (?:branch|checkout) (?:main|lane\d+)`,
].map((s) => rx(s, M_SAFE));

const PLANTUML_LINES = [
  String.raw`@startuml`,
  String.raw`@enduml`,
  String.raw`title S`,
  String.raw`' S`,
  String.raw`' \w+: S`,
  String.raw`hide circle`,
  String.raw`hide empty members`,
  String.raw`skinparam [A-Za-z]+ [A-Za-z]+`,
  String.raw`(?:left to right|top to bottom) direction`,
  // entity
  String.raw`entity "S" as E\d+ \{`,
  String.raw`  (?:\* )?S : S(?: <<(?:PK|FK|UK)>>)*`,
  String.raw`\}`,
  String.raw`E\d+ \}o--\|\| E\d+(?: : S)?`,
  // class
  String.raw`(?:class|interface|enum|struct) "S" as C\d+(?: <<S>>)? \{`,
  String.raw`  [+\-#~]?S(?:\(\))?(?: : S)?`,
  String.raw`C\d+ (?:<\|--|<\|\.\.|-->) C\d+`,
  // component
  String.raw`(?:component|database|node) "S" as N\d+(?: <<S>>)?`,
  String.raw`N\d+ (?:-->|\.\.>|--|\.\.|-\[#[0-9a-f]{6}\]->) N\d+(?: : S)?`,
].map((s) => rx(s, P_SAFE));

function quotedSegments(text) {
  return [...text.matchAll(/"([^"\n]*)"/g)].map((m) => m[1]);
}

/** Reverses the generators' character references. */
const decodeMermaid = (s) => s.replace(/#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
const decodePlantUml = (s) => s.replace(/<U\+([0-9A-F]+)>/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));

describe('hostile names', () => {
  for (const [type, make] of Object.entries(HOSTILE_MODELS)) {
    it(`${type}: every Mermaid line is well-formed and every label is escaped`, () => {
      const text = toMermaid(make()).text;
      const lines = text.split('\n');
      expect(lines.pop()).toBe('');
      for (const line of lines) expect(MERMAID_LINES.some((r) => r.test(line)), line).toBe(true);
      // The header appears once, before any content: an injected newline cannot start a new diagram.
      const headers = lines.filter((l) => /^(erDiagram|classDiagram|gitGraph|flowchart)/.test(l));
      expect(headers).toHaveLength(1);
      expect(lines.filter((l) => l === '---')).toHaveLength(2);
      for (const s of quotedSegments(text)) {
        expect(s.replace(/#\d+;/g, '')).not.toMatch(/[<>"`\\\]\[{}|;:%&$'\n\r#]/);
        expect(s).not.toMatch(/--|__|\/\/|\.\./);
      }
      expect(text).not.toMatch(/(?<!<)<script|onerror=|%%\{|javascript:/i);
    });

    if (type !== 'git_graph') {
      it(`${type}: every PlantUML line is well-formed and every label is escaped`, () => {
        const text = toPlantUml(make()).text;
        const lines = text.split('\n');
        expect(lines.pop()).toBe('');
        for (const line of lines) expect(PLANTUML_LINES.some((r) => r.test(line)), line).toBe(true);
        expect(lines.filter((l) => l === '@startuml')).toHaveLength(1);
        expect(lines.filter((l) => l === '@enduml')).toHaveLength(1);
        expect(lines.at(-1)).toBe('@enduml');
        expect(lines[0]).toBe('@startuml');
        expect(text).not.toMatch(/!include|(?<!<)<script|\[\[|\*\*|~~|""|%date|\$var|\\n/);
      });
    }
  }

  it('keeps the text readable: escaping round-trips to the name with control characters removed', () => {
    const tidy = (s) =>
      s
        .replace(/[\p{Cc}\u2028\u2029]/gu, ' ')
        .replace(/\p{Cf}/gu, '')
        .replace(/\s+/g, ' ')
        .trim();
    const m = toMermaid(HOSTILE_MODELS.module_graph()).text;
    const p = toPlantUml(HOSTILE_MODELS.module_graph()).text;
    const mLabels = quotedSegments(m).map(decodeMermaid);
    const pLabels = quotedSegments(p).map(decodePlantUml);
    for (const h of HOSTILE) {
      expect(mLabels).toContain(tidy(h));
      expect(pLabels).toContain(tidy(h));
    }
  });

  it('never uses repo names as identifiers', () => {
    const text = toMermaid(HOSTILE_MODELS.class()).text;
    expect(text).not.toMatch(/^\s*class (?!c\d+\[)/m);
    const p = toPlantUml(HOSTILE_MODELS.erd()).text;
    expect(p).not.toMatch(/ as (?!E\d+ \{$)/m);
  });
});

describe('dependencies', () => {
  it('does not add the mermaid library', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      expect(Object.keys(pkg[field] ?? {}).filter((n) => /mermaid|plantuml/i.test(n))).toEqual([]);
    }
  });

  it('generates text with its own code, importing no library', () => {
    for (const file of ['diagramSource.js', 'mermaid.js', 'plantuml.js', 'diagramText.js']) {
      const src = fs.readFileSync(path.join(ROOT, 'src/shared/diagrams', file), 'utf8');
      const imports = [...src.matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
      expect(imports.every((i) => i.startsWith('./')), file).toBe(true);
    }
  });
});
