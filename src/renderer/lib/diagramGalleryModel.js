// Diagrams gallery view model (CDIAG-009, epic 17 FR-112, FR-119). Turns the
// diagrams:list answer ({ commitSha, groups: [{ type, label, kind, available,
// reason, diagrams: [{ type, scope, title, source, counts }] }] }, see
// src/main/diagrams/diagramQueries.js) into gallery groups and cards, and the
// empty state that says what each diagram type needs. Every card is computed
// (Epic 18 adds the AI-assisted ones). Pure module, no I/O.
import { DIAGRAM_LABELS } from '../../shared/diagrams/diagramModel.js';

/** What each computed diagram type needs from the repo and the analysis. */
export const TYPE_NEEDS = Object.freeze({
  erd: 'Needs CREATE TABLE statements in .sql files (schema or migrations).',
  class: 'Needs classes, interfaces, structs or enums in TS/JS, Python, Java, C#, Go, Rust, Ruby, C or C++.',
  infra: 'Needs docker-compose*.yml files or Kubernetes manifests.',
  module_graph: 'Needs source files that import each other across folders.',
  import_neighbourhood: 'Pick a file: open it from Files → Dependencies.',
  cochange: 'Pick a file or module: needs git history with commits that change files together.',
  package_tree: 'Needs a lockfile (package-lock.json, yarn.lock, Cargo.lock, Gemfile.lock, conan.lock, …).',
  git_graph: 'Needs git history on the analysed branch.',
});

/** Gallery thumbnail icon per type (Material Design Icons). */
export const TYPE_ICONS = Object.freeze({
  erd: 'database-outline',
  class: 'family-tree',
  infra: 'server-network',
  module_graph: 'graph-outline',
  import_neighbourhood: 'file-tree-outline',
  cochange: 'link-variant',
  package_tree: 'package-variant-closed',
  git_graph: 'source-branch',
});

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const count = (v, one, many = `${one}s`) => `${n(v)} ${n(v) === 1 ? one : many}`;

/** The card's counts line, e.g. '6 tables · 5 relations'. */
export function countsText(type, counts) {
  if (!counts || typeof counts !== 'object') return '';
  const c = counts;
  switch (type) {
    case 'erd':
      return [count(c.tables, 'table'), count(c.relations, 'relation')].join(' · ');
    case 'class':
      return [count(c.types, 'type'), count(c.edges, 'relation')].join(' · ');
    case 'infra':
      return [count(c.nodes, 'object'), count(c.edges, 'link')].join(' · ');
    case 'module_graph':
      return [count(c.modules, 'module'), count(c.edges, 'edge'), ...(n(c.cycles) > 0 ? [count(c.cycles, 'cycle')] : [])].join(' · ');
    case 'import_neighbourhood':
    case 'cochange':
      return [count(c.files, 'file'), count(c.edges, 'edge')].join(' · ');
    case 'package_tree':
      return [count(c.packages, 'package'), `${n(c.direct)} direct`].join(' · ');
    case 'git_graph':
      return n(c.total) > n(c.commits) ? `${n(c.commits)} of ${n(c.total)} commits` : count(c.commits, 'commit');
    default:
      return Object.entries(c).map(([k, v]) => `${n(v)} ${k}`).join(' · ');
  }
}

/** Scope kinds whose key adds the name / method, route and line. */
const NAMED_SCOPES = new Set(['function', 'route', 'machine']);

/**
 * A stable key for a card: its type and scope. Function and route scopes
 * (Epic 19 call types, CALLG-008) and state machine scopes (STAPI-004) add
 * the name / method, route and line, so two functions, routes or machines in
 * one file get different keys.
 */
export function cardKey(type, scope) {
  const base = `${type}|${scope?.kind ?? ''}|${scope?.path ?? ''}|${scope?.from ?? ''}|${scope?.to ?? ''}`;
  if (!NAMED_SCOPES.has(scope?.kind)) return base;
  return `${base}|${scope.name ?? scope.method ?? ''}|${scope.route ?? ''}|${scope.line ?? ''}`;
}

const groupsOf = (list) => (Array.isArray(list?.groups) ? list.groups : []);

/**
 * Gallery groups in type order. Each group has its cards; a group without
 * cards carries a note: why the type is unavailable, else what it needs.
 */
export function galleryGroups(list, selectedKey) {
  return groupsOf(list).map((g) => {
    const label = g.label ?? DIAGRAM_LABELS[g.type] ?? String(g.type);
    const available = g.available !== false;
    const cards = (available && Array.isArray(g.diagrams) ? g.diagrams : []).map((d) => {
      const key = cardKey(d.type ?? g.type, d.scope);
      return {
        key,
        type: d.type ?? g.type,
        scope: d.scope ?? null,
        title: String(d.title ?? label),
        typeLabel: label,
        source: d.source === null || d.source === undefined ? '' : String(d.source),
        counts: countsText(d.type ?? g.type, d.counts),
        computed: 'Computed',
        icon: 'mdi-function-variant',
        thumb: `mdi-${TYPE_ICONS[g.type] ?? 'shape-outline'}`,
        selected: key === selectedKey,
      };
    });
    const note = !available ? (g.reason ?? 'Not available yet') : cards.length === 0 ? (TYPE_NEEDS[g.type] ?? '') : null;
    return { type: g.type, label, available, reason: available ? null : (g.reason ?? null), note, cards };
  });
}

/** Whether the list has at least one card. */
export const hasAnyDiagram = (list) => groupsOf(list).some((g) => g.available !== false && Array.isArray(g.diagrams) && g.diagrams.length > 0);

/** The empty state: every type with what it needs, and why it is unavailable. */
export function emptyStateItems(list) {
  return groupsOf(list).map((g) => ({
    type: g.type,
    label: g.label ?? DIAGRAM_LABELS[g.type] ?? String(g.type),
    needs: TYPE_NEEDS[g.type] ?? '',
    reason: g.available === false ? (g.reason ?? 'Not available yet') : null,
  }));
}

/** The first card in gallery order, or null. */
export function firstCard(groups) {
  for (const g of groups) if (g.cards.length > 0) return g.cards[0];
  return null;
}
