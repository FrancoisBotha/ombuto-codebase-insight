// Type-reference resolution (CDIAG-005, FR-110): raw_type_ref → repo symbols
// through the same file, then resolved imports, then the module; edges of
// kind extends / implements / association; unresolved references external
// and counted per module, never guessed; stable output.
import { describe, it, expect } from 'vitest';
import { resolveTypeEdges, TYPE_EDGE_KIND_OF } from '../../../../src/worker/transform/typeEdges.js';

let nextId = 1;
function sym(path, kind, name, extra = {}) {
  const language = extra.language ?? languageOf(path);
  return {
    id: extra.id ?? nextId++,
    path,
    language,
    kind,
    name,
    qualifiedName: extra.qualifiedName ?? (extra.parent ? `${extra.parent.qualifiedName}.${name}` : name),
    parentId: extra.parent ? extra.parent.id : null,
    startLine: extra.line ?? 1,
  };
}
function ref(owner, kind, targetName, line = owner.startLine) {
  return { id: nextId++, path: owner.path, language: owner.language, symbolId: owner.id, kind, targetName, line };
}
function languageOf(p) {
  if (p.endsWith('.ts')) return 'typescript';
  if (p.endsWith('.py')) return 'python';
  if (p.endsWith('.go')) return 'go';
  if (p.endsWith('.java')) return 'java';
  if (p.endsWith('.rs')) return 'rust';
  return 'javascript';
}
const edgeTriples = (edges) => edges.map((e) => [e.fromSymbolId, e.kind, e.toSymbolId]);

describe('resolveTypeEdges', () => {
  it('resolves a reference to a type declared in the same file', () => {
    const base = sym('src/a/shapes.ts', 'class', 'Shape', { line: 1 });
    const circle = sym('src/a/shapes.ts', 'class', 'Circle', { line: 5 });
    const out = resolveTypeEdges({ symbols: [base, circle], typeRefs: [ref(circle, 'extends', 'Shape', 5)], resolutions: [] });
    expect(edgeTriples(out.edges)).toEqual([[circle.id, 'extends', base.id]]);
    expect(out.edges[0]).toMatchObject({ fromPath: 'src/a/shapes.ts', toPath: 'src/a/shapes.ts', line: 5, refCount: 1 });
    expect(out.stats).toEqual({ refs: 1, resolved: 1, external: 0 });
  });

  it('prefers the same file over an import and the module', () => {
    const local = sym('src/a/x.ts', 'interface', 'Named');
    const other = sym('src/a/y.ts', 'interface', 'Named');
    const user = sym('src/a/x.ts', 'class', 'User', { line: 3 });
    const out = resolveTypeEdges({
      symbols: [local, other, user],
      typeRefs: [ref(user, 'implements', 'Named')],
      resolutions: [{ fromPath: 'src/a/x.ts', toPath: 'src/a/y.ts', kind: 'static', importedNames: ['Named'] }],
    });
    expect(edgeTriples(out.edges)).toEqual([[user.id, 'implements', local.id]]);
  });

  it('resolves through a resolved import that brings the name in', () => {
    const base = sym('src/models/base.ts', 'class', 'Base');
    const user = sym('src/app/user.ts', 'class', 'User');
    const out = resolveTypeEdges({
      symbols: [base, user],
      typeRefs: [ref(user, 'extends', 'Base')],
      resolutions: [{ fromPath: 'src/app/user.ts', toPath: 'src/models/base.ts', kind: 'static', importedNames: ['Base'] }],
    });
    expect(edgeTriples(out.edges)).toEqual([[user.id, 'extends', base.id]]);
    expect(out.edges[0].toPath).toBe('src/models/base.ts');
  });

  it('resolves a qualified name through a whole-module import (namespace / package)', () => {
    const aud = sym('pkg/models/audit.py', 'class', 'Auditable');
    const user = sym('app/user.py', 'class', 'User');
    const out = resolveTypeEdges({
      symbols: [aud, user],
      typeRefs: [ref(user, 'extends', 'models.Auditable')],
      resolutions: [{ fromPath: 'app/user.py', toPath: 'pkg/models/audit.py', kind: 'static', importedNames: null }],
    });
    expect(edgeTriples(out.edges)).toEqual([[user.id, 'extends', aud.id]]);
  });

  it('does not take a bare name from a JS/Python import that did not name it', () => {
    const base = sym('src/models/base.ts', 'class', 'Base');
    const user = sym('src/app/user.ts', 'class', 'User');
    const out = resolveTypeEdges({
      symbols: [base, user],
      typeRefs: [ref(user, 'extends', 'Base')],
      resolutions: [{ fromPath: 'src/app/user.ts', toPath: 'src/models/base.ts', kind: 'static', importedNames: ['other'] }],
    });
    expect(out.edges).toEqual([]);
    expect(out.stats.external).toBe(1);
  });

  it('resolves a bare name through a Java single-type import (whole-module row)', () => {
    const list = sym('src/main/java/app/model/Item.java', 'class', 'Item');
    const cart = sym('src/main/java/app/web/Cart.java', 'class', 'Cart');
    const items = sym('src/main/java/app/web/Cart.java', 'field', 'items', { parent: cart, line: 4 });
    const out = resolveTypeEdges({
      symbols: [list, cart, items],
      typeRefs: [ref(items, 'field_type', 'Item', 4)],
      resolutions: [{ fromPath: 'src/main/java/app/web/Cart.java', toPath: 'src/main/java/app/model/Item.java', kind: 'static', importedNames: null }],
    });
    expect(edgeTriples(out.edges)).toEqual([[cart.id, 'association', list.id]]);
  });

  it('falls back to the module (same folder first) without an import', () => {
    const point = sym('internal/geo/point.go', 'struct', 'Point');
    const shape = sym('internal/geo/shape.go', 'struct', 'Shape');
    const origin = sym('internal/geo/shape.go', 'field', 'Origin', { parent: shape, line: 4 });
    const out = resolveTypeEdges({ symbols: [point, shape, origin], typeRefs: [ref(origin, 'field_type', 'Point', 4)], resolutions: [] });
    expect(edgeTriples(out.edges)).toEqual([[shape.id, 'association', point.id]]);
  });

  it('resolves within the module (MODULE_DEPTH folders) when the folder has no match', () => {
    const point = sym('src/geo/core/point.ts', 'class', 'Point');
    const shape = sym('src/geo/draw/shape.ts', 'class', 'Shape');
    const out = resolveTypeEdges({ symbols: [point, shape], typeRefs: [ref(shape, 'extends', 'Point')], resolutions: [] });
    expect(edgeTriples(out.edges)).toEqual([[shape.id, 'extends', point.id]]);
  });

  it('treats an unresolved reference as external, counted per module, and writes no edge', () => {
    const user = sym('src/app/user.ts', 'class', 'User');
    const name = sym('src/app/user.ts', 'field', 'el', { parent: user, line: 2 });
    const other = sym('lib/x/thing.ts', 'class', 'Thing');
    const out = resolveTypeEdges({
      symbols: [user, name, other],
      typeRefs: [ref(user, 'extends', 'React.Component'), ref(name, 'field_type', 'HTMLElement', 2), ref(other, 'implements', 'Missing')],
      resolutions: [],
    });
    expect(out.edges).toEqual([]);
    expect(out.stats).toEqual({ refs: 3, resolved: 0, external: 3 });
    expect(out.modules).toEqual([
      { modulePath: 'lib/x', refCount: 1, resolvedCount: 0, externalCount: 1 },
      { modulePath: 'src/app', refCount: 2, resolvedCount: 0, externalCount: 2 },
    ]);
  });

  it('never guesses between two candidates at the same step', () => {
    const a = sym('src/m/a.ts', 'class', 'Dup');
    const b = sym('src/m/b.ts', 'class', 'Dup');
    const user = sym('src/m/c.ts', 'class', 'User');
    const out = resolveTypeEdges({ symbols: [a, b, user], typeRefs: [ref(user, 'extends', 'Dup')], resolutions: [] });
    expect(out.edges).toEqual([]);
    expect(out.stats.external).toBe(1);
  });

  it('does not match a qualified name to a local type of the same last segment', () => {
    const element = sym('src/m/a.ts', 'class', 'Element');
    const view = sym('src/m/a.ts', 'class', 'View');
    const out = resolveTypeEdges({ symbols: [element, view], typeRefs: [ref(view, 'return_type', 'JSX.Element')], resolutions: [] });
    expect(out.edges).toEqual([]);
  });

  it('does not resolve across language families', () => {
    const py = sym('src/m/user.py', 'class', 'User');
    const ts = sym('src/m/view.ts', 'class', 'View');
    const out = resolveTypeEdges({ symbols: [py, ts], typeRefs: [ref(ts, 'extends', 'User')], resolutions: [] });
    expect(out.edges).toEqual([]);
  });

  it('maps kinds: extends, implements, embeds, field_type and return_type', () => {
    expect(TYPE_EDGE_KIND_OF.extends).toBe('extends');
    expect(TYPE_EDGE_KIND_OF.implements).toBe('implements');
    expect(TYPE_EDGE_KIND_OF.field_type).toBe('association');
    expect(TYPE_EDGE_KIND_OF.return_type).toBe('association');

    const base = sym('svc/core/base.go', 'struct', 'Base');
    const reader = sym('svc/core/base.go', 'interface', 'Reader');
    const rw = sym('svc/core/base.go', 'interface', 'ReadWriter');
    const svc = sym('svc/core/base.go', 'struct', 'Service');
    const get = sym('svc/core/base.go', 'method', 'Get', { qualifiedName: 'Service.Get', line: 20 });
    const out = resolveTypeEdges({
      symbols: [base, reader, rw, svc, get],
      typeRefs: [ref(svc, 'embeds', 'Base'), ref(svc, 'embeds', 'Reader'), ref(rw, 'embeds', 'Reader'), ref(get, 'return_type', 'Base', 20)],
      resolutions: [],
    });
    expect(edgeTriples(out.edges).sort()).toEqual(
      [
        [svc.id, 'extends', base.id], // struct embeds struct
        [svc.id, 'implements', reader.id], // struct embeds interface
        [rw.id, 'extends', reader.id], // interface embeds interface
        [svc.id, 'association', base.id], // Go method (receiver Service) returns Base
      ].sort(),
    );
  });

  it('collapses repeated references into one edge with a ref count and the first line', () => {
    const item = sym('src/m/item.ts', 'class', 'Item', { line: 1 });
    const cart = sym('src/m/item.ts', 'class', 'Cart', { line: 5 });
    const a = sym('src/m/item.ts', 'field', 'first', { parent: cart, line: 6 });
    const b = sym('src/m/item.ts', 'method', 'last', { parent: cart, line: 9 });
    const out = resolveTypeEdges({ symbols: [item, cart, a, b], typeRefs: [ref(b, 'return_type', 'Item', 9), ref(a, 'field_type', 'Item', 6)], resolutions: [] });
    expect(out.edges).toEqual([
      { fromSymbolId: cart.id, toSymbolId: item.id, kind: 'association', refCount: 2, fromPath: 'src/m/item.ts', toPath: 'src/m/item.ts', line: 6 },
    ]);
  });

  it('skips references whose owner is not a type or a type member (top-level function return types)', () => {
    const item = sym('src/m/item.ts', 'class', 'Item');
    const make = sym('src/m/item.ts', 'function', 'make');
    const out = resolveTypeEdges({ symbols: [item, make], typeRefs: [ref(make, 'return_type', 'Item')], resolutions: [] });
    expect(out.edges).toEqual([]);
    expect(out.stats.refs).toBe(0);
  });

  it('gives identical output whatever the input order', () => {
    const syms = [
      sym('src/a/one.ts', 'class', 'A', { line: 1 }),
      sym('src/a/one.ts', 'class', 'B', { line: 3 }),
      sym('src/a/two.ts', 'interface', 'C', { line: 1 }),
      sym('src/b/three.ts', 'class', 'D', { line: 1 }),
    ];
    const [A, B, C, D] = syms;
    const refs = [ref(B, 'extends', 'A'), ref(B, 'implements', 'C'), ref(D, 'extends', 'B'), ref(A, 'implements', 'Nope'), ref(D, 'implements', 'Gone')];
    const resolutions = [{ fromPath: 'src/b/three.ts', toPath: 'src/a/one.ts', kind: 'static', importedNames: ['B'] }];
    const first = resolveTypeEdges({ symbols: syms, typeRefs: refs, resolutions });
    const second = resolveTypeEdges({ symbols: [...syms].reverse(), typeRefs: [...refs].reverse(), resolutions });
    expect(second).toEqual(first);
    expect(edgeTriples(first.edges)).toEqual([
      [B.id, 'extends', A.id],
      [B.id, 'implements', C.id],
      [D.id, 'extends', B.id],
    ]);
  });
});
