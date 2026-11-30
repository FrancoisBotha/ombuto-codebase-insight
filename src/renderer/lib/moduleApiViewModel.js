// Module API on the Diagrams screen (STAPI-006, epic 20 FR-141). Pure helper
// for DiagramsView reading the diagrams:list apiGroups
// (src/main/diagrams/apiDiagrams.js):
//   moduleApiGroup   the gallery's Module API group: one card per module with
//                    exported symbols ('5 symbols · 2 consumers'), or the
//                    reason it is unavailable; null when main sends no
//                    apiGroups
// The diagram itself is an Epic 17 box model drawn by the box renderer
// (src/renderer/lib/boxDiagramModel.js) and exported like any other.
// Repo-derived text is returned as plain strings for Vue text interpolation.
import { API_DIAGRAM_LABELS, MODULE_API_TYPE } from '../../shared/diagrams/moduleApiModel.js';
import { cardKey } from './diagramGalleryModel.js';

export const NO_EXPORTS_NOTE = 'Needs exported functions, classes or constants in TS/JS, Python, Java, C#, Go, Rust, Ruby, C or C++.';

const str = (v) => (v === null || v === undefined ? '' : String(v));
const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const count = (v, one, many = `${one}s`) => `${n(v)} ${n(v) === 1 ? one : many}`;

/** The gallery's Module API group, or null when the list has no apiGroups. */
export function moduleApiGroup(list, selectedKey) {
  if (!Array.isArray(list?.apiGroups)) return null;
  const g = list.apiGroups.find((x) => x?.type === MODULE_API_TYPE);
  const label = API_DIAGRAM_LABELS.module_api;
  const available = g ? g.available !== false : false;
  const reason = available ? null : str(g?.reason) || 'Not available yet';
  const cards = (available && Array.isArray(g.diagrams) ? g.diagrams : []).map((d) => {
    const scope = d.scope ?? null;
    const key = cardKey(MODULE_API_TYPE, scope);
    return {
      key,
      type: MODULE_API_TYPE,
      scope,
      title: str(d.title) || label,
      typeLabel: label,
      source: str(d.source),
      counts: [count(d.counts?.symbols, 'symbol'), count(d.counts?.consumers, 'consumer')].join(' · '),
      computed: 'Computed',
      icon: 'mdi-function-variant',
      thumb: 'mdi-api',
      selected: key === selectedKey,
    };
  });
  const note = !available ? reason : cards.length === 0 ? NO_EXPORTS_NOTE : null;
  return { type: MODULE_API_TYPE, label, available, reason, note, cards };
}
