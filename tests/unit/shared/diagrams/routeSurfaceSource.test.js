// Mermaid flowchart and PlantUML component output for the route surface
// (STAPI-008, epic 20 FR-140, FR-142): the route tree (prefix -> routes) with
// method colours, the documentation tags and the declared-but-not-found
// operations, against golden files, plus escaping of hostile repo text.
// Golden files live in tests/fixtures/diagrams/golden/ (route_surface.mmd /
// .puml); regenerate them with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/shared/diagrams/routeSurfaceSource.test.js
// and review the diff by hand.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { toMermaid, toPlantUml, formatSupport } from '../../../../src/shared/diagrams/diagramSource.js';
import { exportMenu, exportFileName } from '../../../../src/shared/diagrams/diagramExport.js';
import { DIAGRAM_KIND, DIAGRAM_LABELS } from '../../../../src/shared/diagrams/diagramModel.js';
import {
  ROUTE_METHOD_TONES,
  ROUTE_DOC_TAGS,
  isRouteSurfaceType,
  routeNodeText,
} from '../../../../src/shared/diagrams/routeSurfaceModel.js';
import { METHOD_TONES } from '../../../../src/renderer/lib/callDiagramViewModel.js';
import { routeSurfaceModel } from '../../../fixtures/diagrams/routeSurfaceModels.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.resolve(here, '../../../fixtures/diagrams/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) fs.writeFileSync(file, text);
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

describe('route surface type', () => {
  it('is a graph type with its own label', () => {
    expect(isRouteSurfaceType('route_surface')).toBe(true);
    expect(isRouteSurfaceType('module_api')).toBe(false);
    expect(DIAGRAM_KIND.route_surface).toBe('graph');
    expect(DIAGRAM_LABELS.route_surface).toBe('Route surface');
  });

  it('reuses the Epic 19 method tones', () => {
    expect(ROUTE_METHOD_TONES).toEqual(METHOD_TONES);
  });

  it('names the documentation tags', () => {
    expect(ROUTE_DOC_TAGS).toEqual({ undocumented: 'undocumented', declared_not_found: 'declared, not found' });
  });

  it('writes a route as method, path, handler, module and tag; a declared operation with its spec file', () => {
    const m = routeSurfaceModel();
    const text = (id) => routeNodeText(m.nodes.find((n) => n.id.startsWith(id)));
    expect(text('prefix:/orders')).toBe('/orders');
    expect(text('route:GET /orders@')).toBe('GET /orders - listOrders - src/orders');
    expect(text('route:POST /orders@')).toBe('POST /orders - createOrder - src/orders - undocumented');
    expect(text('declared:PUT')).toBe('PUT /orders/{id} - declared, not found - openapi.yaml');
  });
});

describe('route surface Mermaid flowchart', () => {
  it('matches the golden file', () => {
    const { text } = toMermaid(routeSurfaceModel());
    expect(text).toBe(golden('route_surface.mmd', text));
  });

  it('is a flowchart route tree: prefixes linked to their routes, one class per method, tags as classes', () => {
    const { text } = toMermaid(routeSurfaceModel());
    expect(text).toMatch(/^flowchart LR$/m);
    expect(text).toContain('%% note: 2 OpenAPI paths not matched');
    expect(text).toMatch(/classDef undocumented /);
    expect(text).toMatch(/classDef notfound .*stroke-dasharray/);
    expect(text.match(/ --> /g)).toHaveLength(6);
  });

  it('escapes hostile repo text', () => {
    const { text } = toMermaid(routeSurfaceModel({ name: (n) => `${n}"]\n  click n1 call alert()` }));
    expect(text).not.toMatch(/^\s*click /m);
    for (const line of text.split('\n').filter((l) => /^\s+n\d+[([]/.test(l))) expect(line.match(/"/g)).toHaveLength(2);
  });
});

describe('route surface PlantUML', () => {
  it('is supported and matches the golden file', () => {
    expect(formatSupport('route_surface', 'plantuml')).toMatchObject({ supported: true });
    const { text } = toPlantUml(routeSurfaceModel());
    expect(text).toBe(golden('route_surface.puml', text));
  });

  it('escapes hostile repo text', () => {
    const { text } = toPlantUml(routeSurfaceModel({ name: (n) => `${n}"\n@enduml\n!include x` }));
    expect(text.match(/@enduml/g)).toHaveLength(1);
    expect(text).not.toMatch(/^!include/m);
  });
});

describe('route surface exports', () => {
  it('offers every Epic 17 format and names the file after the title', () => {
    expect(exportMenu('route_surface').filter((x) => x.disabled).map((x) => x.id)).toEqual([]);
    expect(exportFileName({ repoName: 'harbor', title: 'Route surface', type: 'route_surface', commitSha: 'a'.repeat(40) }, 'mmd')).toBe('harbor-route-surface-aaaaaaa.mmd');
  });
});
