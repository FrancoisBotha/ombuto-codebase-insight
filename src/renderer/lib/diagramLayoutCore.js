// Diagram layout with elkjs (CDIAG-009, epic 17 FR-113, NFR-031). Runs inside
// the generalised Epic 06 layout worker
// (src/renderer/workers/moduleLayout.worker.js, through handleLayoutRequest
// in moduleLayoutCore.js) so box and graph diagrams lay out off the UI thread.
// Pure apart from the `elk` passed in; no DOM.
//
// The renderer posts diagramLayoutInput(model): only ids, row ids and edge
// ends, so the worker message stays small. ELK sees generated ids (n0, n0r1e,
// e0), never repo-derived text.
//
// Box diagrams: layered, left to right, orthogonal edge routing. Each box is
// BOX_WIDTH wide and HEADER_HEIGHT + rows × ROW_HEIGHT tall. A row-to-row
// connector (ERD foreign key) leaves its source row on the east side and
// enters its target row on the west side, through fixed ports at the row
// centres; if elkjs rejects the ports, the layout is retried box to box.
//
// Graph diagrams: layered, top to bottom, nodes sized for their labels; a
// state machine's start node (STAPI-004) is a small square for its dot.
//
// Result: { kind, width, height, boxes | nodes: { [id]: {x, y, width, height} },
//           edges: { [id]: { points: [{x, y}, ...] } } }
import { BOX_WIDTH, HEADER_HEIGHT, ROW_HEIGHT, rowCentre } from './boxDiagramModel.js';
import { START_DOT_SIZE } from './stateDiagramViewModel.js';
import { routeNodeChars } from '../../shared/diagrams/routeSurfaceModel.js';

const BOX_OPTIONS = Object.freeze({
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.spacing.nodeNode': '40',
  'elk.layered.spacing.nodeNodeBetweenLayers': '70',
  'elk.layered.spacing.edgeNodeBetweenLayers': '20',
  'elk.spacing.componentComponent': '50',
  'elk.padding': '[top=20,left=20,bottom=20,right=20]',
});

const GRAPH_OPTIONS = Object.freeze({
  'elk.algorithm': 'layered',
  'elk.direction': 'DOWN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.spacing.nodeNode': '24',
  'elk.layered.spacing.nodeNodeBetweenLayers': '40',
  'elk.spacing.componentComponent': '32',
  'elk.padding': '[top=20,left=20,bottom=20,right=20]',
});

export const GRAPH_NODE_HEIGHT = 36;
const GRAPH_NODE_MIN_W = 80;
const GRAPH_NODE_MAX_W = 260;

const str = (v) => (v === null || v === undefined ? null : String(v));

/**
 * The plain layout input the worker needs: kind, box / node ids (with row
 * ids, node label lengths) and edge ends. Throws for the git graph, which
 * has its own lane layout.
 */
export function diagramLayoutInput(model) {
  const kind = model?.kind;
  if (kind === 'box') {
    return {
      kind,
      boxes: (model.boxes ?? []).map((b) => ({ id: String(b.id), rows: (b.rows ?? []).map((r) => String(r.id)) })),
      edges: (model.edges ?? []).map((e) => ({ id: String(e.id), from: String(e.from), to: String(e.to), fromRow: str(e.fromRow), toRow: str(e.toRow) })),
    };
  }
  if (kind === 'graph') {
    return {
      kind,
      // Route surface nodes (STAPI-008) are sized for their second line too: tag, handler, module.
      nodes: (model.nodes ?? []).map((n) =>
        model.type === 'state_machine' && n.kind === 'start'
          ? { id: String(n.id), chars: 0, dot: true }
          : { id: String(n.id), chars: model.type === 'route_surface' ? routeNodeChars(n) : String(n.label ?? n.id).length },
      ),
      edges: (model.edges ?? []).map((e) => ({ id: String(e.id), from: String(e.from), to: String(e.to) })),
    };
  }
  throw new Error(`No elkjs layout for ${kind === 'git' ? 'the git graph (it uses a lane layout)' : `diagram kind ${String(kind)}`}`);
}

/** The ELK graph of a box diagram; `ports: false` routes every connector box to box. */
export function buildBoxElkGraph(input, { ports = true } = {}) {
  const boxIndex = new Map(input.boxes.map((b, i) => [b.id, i]));
  const portsOf = input.boxes.map(() => new Map());
  const portFor = (boxId, rowId, side) => {
    const bi = boxIndex.get(boxId);
    const ri = rowId === null ? -1 : input.boxes[bi].rows.indexOf(rowId);
    if (!ports || ri < 0) return `n${bi}`;
    const id = `n${bi}r${ri}${side === 'EAST' ? 'e' : 'w'}`;
    if (!portsOf[bi].has(id)) {
      portsOf[bi].set(id, { id, x: side === 'EAST' ? BOX_WIDTH : 0, y: rowCentre(ri), width: 0, height: 0, layoutOptions: { 'elk.port.side': side } });
    }
    return id;
  };
  const edges = [];
  input.edges.forEach((e, i) => {
    if (!boxIndex.has(e.from) || !boxIndex.has(e.to)) return;
    edges.push({ id: `e${i}`, sources: [portFor(e.from, e.fromRow, 'EAST')], targets: [portFor(e.to, e.toRow, 'WEST')] });
  });
  const children = input.boxes.map((b, i) => {
    const node = { id: `n${i}`, width: BOX_WIDTH, height: HEADER_HEIGHT + b.rows.length * ROW_HEIGHT };
    if (portsOf[i].size > 0) {
      node.layoutOptions = { 'elk.portConstraints': 'FIXED_POS' };
      node.ports = [...portsOf[i].values()];
    }
    return node;
  });
  return { id: 'root', layoutOptions: { ...BOX_OPTIONS }, children, edges };
}

/** The ELK graph of a graph diagram. */
export function buildGraphElkGraph(input) {
  const index = new Map(input.nodes.map((n, i) => [n.id, i]));
  return {
    id: 'root',
    layoutOptions: { ...GRAPH_OPTIONS },
    children: input.nodes.map((n, i) =>
      n.dot
        ? { id: `n${i}`, width: START_DOT_SIZE, height: START_DOT_SIZE }
        : { id: `n${i}`, width: Math.min(GRAPH_NODE_MAX_W, Math.max(GRAPH_NODE_MIN_W, n.chars * 7 + 24)), height: GRAPH_NODE_HEIGHT },
    ),
    edges: input.edges
      .map((e, i) => (index.has(e.from) && index.has(e.to) ? { id: `e${i}`, sources: [`n${index.get(e.from)}`], targets: [`n${index.get(e.to)}`] } : null))
      .filter(Boolean),
  };
}

function edgePoints(elkEdge) {
  const points = [];
  for (const s of elkEdge?.sections ?? []) {
    const seq = [s.startPoint, ...(s.bendPoints ?? []), s.endPoint];
    for (const p of seq) {
      if (!p) continue;
      const last = points.at(-1);
      if (!last || last.x !== p.x || last.y !== p.y) points.push({ x: p.x, y: p.y });
    }
  }
  return points;
}

/** Positions by model id from an ELK result laid out from `input`. */
export function readDiagramLayout(input, result) {
  const items = input.kind === 'box' ? input.boxes : input.nodes;
  const frames = {};
  for (const c of result?.children ?? []) {
    const i = Number(String(c.id).slice(1));
    const item = items[i];
    if (item) frames[item.id] = { x: c.x ?? 0, y: c.y ?? 0, width: c.width ?? 0, height: c.height ?? 0 };
  }
  const edges = {};
  for (const e of result?.edges ?? []) {
    const src = input.edges[Number(String(e.id).slice(1))];
    if (src) edges[src.id] = { points: edgePoints(e) };
  }
  return {
    kind: input.kind,
    width: result?.width ?? 0,
    height: result?.height ?? 0,
    [input.kind === 'box' ? 'boxes' : 'nodes']: frames,
    edges,
  };
}

/**
 * Lay out a diagram layout input with `elk` (anything with layout(graph) →
 * Promise). Box diagrams fall back to box-to-box connectors when the port
 * layout fails.
 */
export async function layoutDiagramWith(elk, input) {
  if (input?.kind === 'box') {
    try {
      return readDiagramLayout(input, await elk.layout(buildBoxElkGraph(input)));
    } catch {
      return readDiagramLayout(input, await elk.layout(buildBoxElkGraph(input, { ports: false })));
    }
  }
  if (input?.kind === 'graph') return readDiagramLayout(input, await elk.layout(buildGraphElkGraph(input)));
  throw new Error(`No elkjs layout for diagram kind ${String(input?.kind)}`);
}
