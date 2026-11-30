// Type-reference resolution for C and C++ (CCPP-006, epic 53 FR-260): unions
// are types; C and C++ are one language family; an #include brings the
// header's types in; a friend class is an association; a field typed by a
// typedef name resolves through the typedef to the struct it aliases; an
// out-of-line method (`void Scene::add()`, its parent the namespace) belongs
// to its class by qualified name, also when the class is in a header in
// another folder.
import { describe, it, expect } from 'vitest';
import { resolveTypeEdges, TYPE_EDGE_KIND_OF } from '../../../../src/worker/transform/typeEdges.js';

let nextId = 1;
function sym(path, kind, name, extra = {}) {
  return {
    id: nextId++,
    path,
    language: extra.language ?? 'cpp',
    kind,
    name,
    qualifiedName: extra.qualifiedName ?? (extra.parent ? `${extra.parent.qualifiedName}::${name}` : name),
    parentId: extra.parent ? extra.parent.id : null,
    startLine: extra.line ?? 1,
  };
}
function ref(owner, kind, targetName, line = owner.startLine) {
  return { id: nextId++, path: owner.path, language: owner.language, symbolId: owner.id, kind, targetName, line };
}
const edgeTriples = (edges) => edges.map((e) => [e.fromSymbolId, e.kind, e.toSymbolId]);

describe('resolveTypeEdges · C and C++', () => {
  it('maps the friend reference kind to association', () => {
    expect(TYPE_EDGE_KIND_OF.friend).toBe('association');
  });

  it('resolves C struct and union fields, a union being a type, and keeps a self-reference', () => {
    const point = sym('src/geom.c', 'struct', 'point', { language: 'c' });
    const value = sym('src/geom.c', 'union', 'value', { language: 'c', line: 5 });
    const rect = sym('src/geom.c', 'struct', 'rect', { language: 'c', line: 10 });
    const origin = sym('src/geom.c', 'field', 'origin', { language: 'c', parent: rect, line: 11 });
    const tag = sym('src/geom.c', 'field', 'tag', { language: 'c', parent: rect, line: 12 });
    const next = sym('src/geom.c', 'field', 'next', { language: 'c', parent: rect, line: 13 });
    const at = sym('src/geom.c', 'field', 'at', { language: 'c', parent: value, line: 6 });
    const out = resolveTypeEdges({
      symbols: [point, value, rect, origin, tag, next, at],
      typeRefs: [ref(origin, 'field_type', 'point'), ref(tag, 'field_type', 'value'), ref(next, 'field_type', 'rect'), ref(at, 'field_type', 'point')],
    });
    expect(edgeTriples(out.edges)).toEqual([
      [value.id, 'association', point.id],
      [rect.id, 'association', point.id],
      [rect.id, 'association', value.id],
      [rect.id, 'association', rect.id],
    ]);
  });

  it('resolves a field typed by a typedef name through the typedef to its struct, in another file', () => {
    const point = sym('include/geom.h', 'struct', 'point', { language: 'c' });
    const alias = sym('include/geom.h', 'typedef', 'point_t', { language: 'c', line: 5 });
    const rect = sym('src/shapes.c', 'struct', 'rect', { language: 'c' });
    const size = sym('src/shapes.c', 'field', 'size', { language: 'c', parent: rect, line: 2 });
    const out = resolveTypeEdges({
      symbols: [point, alias, rect, size],
      typeRefs: [ref(alias, 'field_type', 'point'), ref(size, 'field_type', 'point_t')],
      resolutions: [{ fromPath: 'src/shapes.c', toPath: 'include/geom.h', importedNames: null }],
    });
    expect(edgeTriples(out.edges)).toEqual([[rect.id, 'association', point.id]]);
    // the typedef's own reference is not a type relationship: not counted
    expect(out.stats).toEqual({ refs: 1, resolved: 1, external: 0 });
  });

  it('brings a header’s types in through an #include, across modules', () => {
    const ns = sym('include/geo/shape.hpp', 'namespace', 'geo');
    const shape = sym('include/geo/shape.hpp', 'class', 'Shape', { parent: ns });
    const app = sym('apps/viewer/main.cpp', 'class', 'Viewer');
    const out = resolveTypeEdges({
      symbols: [ns, shape, app],
      typeRefs: [ref(app, 'extends', 'Shape')],
      resolutions: [{ fromPath: 'apps/viewer/main.cpp', toPath: 'include/geo/shape.hpp', importedNames: null }],
    });
    expect(edgeTriples(out.edges)).toEqual([[app.id, 'extends', shape.id]]);
  });

  it('treats C and C++ as one family: a C++ class can use a struct from a C file', () => {
    const point = sym('src/point.c', 'struct', 'point', { language: 'c' });
    const user = sym('src/user.cpp', 'class', 'User');
    const out = resolveTypeEdges({ symbols: [point, user], typeRefs: [ref(user, 'field_type', 'point')] });
    expect(edgeTriples(out.edges)).toEqual([[user.id, 'association', point.id]]);
  });

  it('gives an out-of-line method to its class by qualified name, the class in a header in another folder', () => {
    const hns = sym('include/scene.hpp', 'namespace', 'geo');
    const scene = sym('include/scene.hpp', 'class', 'Scene', { parent: hns, line: 3 });
    const circle = sym('include/scene.hpp', 'class', 'Circle', { parent: hns, line: 10 });
    const other = sym('lib/other.hpp', 'class', 'Scene', { qualifiedName: 'other::Scene' });
    const sns = sym('src/scene.cpp', 'namespace', 'geo');
    const largest = sym('src/scene.cpp', 'method', 'largest', { parent: sns, qualifiedName: 'geo::Scene::largest', line: 4 });
    const out = resolveTypeEdges({
      symbols: [hns, scene, circle, other, sns, largest],
      typeRefs: [ref(largest, 'return_type', 'Circle')],
      resolutions: [{ fromPath: 'src/scene.cpp', toPath: 'include/scene.hpp', importedNames: null }],
    });
    expect(edgeTriples(out.edges)).toEqual([[scene.id, 'association', circle.id]]);
  });

  it('resolves friend classes and member types to associations, merged with field references', () => {
    const scene = sym('src/scene.hpp', 'class', 'Scene');
    const inspector = sym('src/scene.hpp', 'class', 'Inspector', { line: 20 });
    const field = sym('src/scene.hpp', 'field', 'inspector_', { parent: scene, line: 4 });
    const out = resolveTypeEdges({
      symbols: [scene, inspector, field],
      typeRefs: [ref(scene, 'friend', 'Inspector', 3), ref(field, 'field_type', 'Inspector', 4)],
    });
    expect(out.edges).toEqual([expect.objectContaining({ fromSymbolId: scene.id, toSymbolId: inspector.id, kind: 'association', refCount: 2, line: 3 })]);
  });
});
