// Class members and type references for Java, C#, Go and Rust (CDIAG-004,
// epic 17 FR-109): per-language fixtures in tests/fixtures/parse/classes/.
// Fields (and C# properties) become raw_symbol rows with visibility and the
// declared type text as written; extends / implements / Go embedding / Rust
// trait impls / field and return types become type references on the owning
// symbol. Built-in types and type parameters are not references.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/classes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['java', 'c_sharp', 'go', 'rust'] });
});

const parse = (language, text) => {
  const r = extractSource({ language, text, grammars });
  expect(r.status, r.error).toBe('parsed');
  return r.symbols;
};
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const refs = (sym) => sym.typeRefs.map((r) => [r.kind, r.target]);
const member = (s, name) => {
  expect(s[name], `no symbol ${name}`).toBeDefined();
  return { kind: s[name].kind, visibility: s[name].visibility, typeText: s[name].typeText };
};

it('bumps EXTRACT_VERSION so existing databases are re-parsed with the new members', () => {
  expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(4); // 4 = Java, C#, Go and Rust members; later tickets bump it again
});

describe('class members · Java', () => {
  const text = read('Members.java');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('java', text);
    s = byName(symbols);
  });

  it('records fields with visibility modifiers (package-private as package) and type text as written', () => {
    expect(member(s, 'Car.name')).toEqual({ kind: 'field', visibility: 'public', typeText: 'String' });
    expect(member(s, 'Car.engine')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Engine' });
    expect(member(s, 'Car.wheels')).toEqual({ kind: 'field', visibility: 'protected', typeText: 'List<Wheel>' });
    expect(member(s, 'Car.TAGS')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Map<String, Tag>' });
    expect(symbols[s['Car.engine'].parentIndex].name).toBe('Car');
    expect(s['Car.engine']).toMatchObject({ startLine: lineOf(text, 'private Engine engine'), metrics: null, isExported: false });
    expect(s['Car.name'].isExported).toBe(true);
  });

  it('records each declarator of a multi-variable field declaration', () => {
    expect(member(s, 'Car.count')).toEqual({ kind: 'field', visibility: 'package', typeText: 'int' });
    expect(member(s, 'Car.total')).toEqual({ kind: 'field', visibility: 'package', typeText: 'int' });
  });

  it('records interface constants and enum fields; record components as private fields', () => {
    expect(member(s, 'Drivable.MAX')).toEqual({ kind: 'field', visibility: 'public', typeText: 'int' });
    expect(member(s, 'Color.shade')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Shade' });
    expect(member(s, 'Point.x')).toEqual({ kind: 'field', visibility: 'private', typeText: 'int' });
  });

  it('records method visibility and return type text; constructors get no return type', () => {
    expect(member(s, 'Car.start')).toEqual({ kind: 'method', visibility: 'private', typeText: 'Status' });
    expect(member(s, 'Car.stop')).toEqual({ kind: 'method', visibility: 'public', typeText: 'void' });
    expect(member(s, 'Car.find')).toEqual({ kind: 'method', visibility: 'protected', typeText: 'Optional<T>' });
    expect(member(s, 'Car.Car')).toEqual({ kind: 'method', visibility: 'public', typeText: null });
    expect(s['Car.start'].metrics).toMatchObject({ paramCount: 0 });
  });

  it('records extends and implements on classes, enums and records, and extends on interfaces', () => {
    expect(refs(s.Car).filter(([k]) => k === 'extends' || k === 'implements')).toEqual([
      ['extends', 'Vehicle'],
      ['implements', 'Comparable'],
      ['implements', 'app.io.Serializable'],
    ]);
    expect(s.Car.typeRefs[0].line).toBe(lineOf(text, 'public class Car'));
    expect(refs(s.Drivable)).toEqual([
      ['extends', 'Movable'],
      ['extends', 'app.Steerable'],
    ]);
    expect(refs(s.Color)).toEqual([['implements', 'Paintable']]);
    expect(refs(s.Point)).toEqual([['implements', 'Shape']]);
  });

  it('records field and return type references, skipping built-ins, primitives and type parameters', () => {
    expect(refs(s['Car.engine'])).toEqual([['field_type', 'Engine']]);
    expect(refs(s['Car.wheels'])).toEqual([['field_type', 'Wheel']]);
    expect(refs(s['Car.TAGS'])).toEqual([['field_type', 'Tag']]);
    expect(refs(s['Car.name'])).toEqual([]);
    expect(refs(s['Car.count'])).toEqual([]);
    expect(refs(s['Car.start'])).toEqual([['return_type', 'Status']]);
    expect(refs(s['Car.stop'])).toEqual([]);
    expect(refs(s['Car.find'])).toEqual([]);
  });
});

describe('class members · C#', () => {
  const text = read('Members.cs');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('c_sharp', text);
    s = byName(symbols);
  });

  it('records fields with visibility (default private, internal as package, protected internal as protected)', () => {
    expect(member(s, 'App.Model.Car.Name')).toEqual({ kind: 'field', visibility: 'public', typeText: 'string' });
    expect(member(s, 'App.Model.Car.engine')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Engine' });
    expect(member(s, 'App.Model.Car.wheels')).toEqual({ kind: 'field', visibility: 'protected', typeText: 'List<Wheel>' });
    expect(member(s, 'App.Model.Car.count')).toEqual({ kind: 'field', visibility: 'package', typeText: 'int' });
    expect(member(s, 'App.Model.Car.total')).toEqual({ kind: 'field', visibility: 'package', typeText: 'int' });
    expect(member(s, 'App.Model.Car.owner')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Owner' });
    expect(member(s, 'App.Model.Car.tag')).toEqual({ kind: 'field', visibility: 'protected', typeText: 'Tag' });
    expect(member(s, 'App.Model.Point.X')).toEqual({ kind: 'field', visibility: 'public', typeText: 'int' });
    expect(s['App.Model.Car.engine']).toMatchObject({ startLine: lineOf(text, 'private Engine engine'), metrics: null });
    expect(symbols[s['App.Model.Car.engine'].parentIndex].name).toBe('Car');
  });

  it('records properties (auto, accessor-bodied, expression-bodied, interface, record positional)', () => {
    expect(member(s, 'App.Model.Car.Speed')).toEqual({ kind: 'property', visibility: 'public', typeText: 'Speed' });
    expect(member(s, 'App.Model.Car.Driver')).toEqual({ kind: 'property', visibility: 'private', typeText: 'Driver' });
    expect(member(s, 'App.Model.Car.Doors')).toEqual({ kind: 'property', visibility: 'public', typeText: 'int' });
    expect(member(s, 'App.Model.IDrivable.Gear')).toEqual({ kind: 'property', visibility: 'public', typeText: 'Gear' });
    expect(member(s, 'App.Model.Person.Name')).toEqual({ kind: 'property', visibility: 'public', typeText: 'string' });
    expect(refs(s['App.Model.Car.Speed'])).toEqual([['field_type', 'Speed']]);
    expect(refs(s['App.Model.Car.Doors'])).toEqual([]);
  });

  it('records method visibility and return type text', () => {
    expect(member(s, 'App.Model.Car.Start')).toEqual({ kind: 'method', visibility: 'private', typeText: 'Status' });
    expect(member(s, 'App.Model.Car.Stop')).toEqual({ kind: 'method', visibility: 'public', typeText: 'void' });
    expect(member(s, 'App.Model.Car.Build')).toEqual({ kind: 'method', visibility: 'private', typeText: 'Task<Report>' });
    expect(member(s, 'App.Model.Car.Car')).toEqual({ kind: 'method', visibility: 'public', typeText: null });
    expect(refs(s['App.Model.Car.Start'])).toEqual([['return_type', 'Status']]);
    expect(refs(s['App.Model.Car.Build'])).toEqual([['return_type', 'Report']]);
    expect(refs(s['App.Model.Car.Stop'])).toEqual([]);
  });

  it('splits a class base list into extends (first, unless I-prefixed) and implements', () => {
    expect(refs(s['App.Model.Car']).filter(([k]) => k === 'extends' || k === 'implements')).toEqual([
      ['extends', 'Vehicle'],
      ['implements', 'IComparable'],
      ['implements', 'App.IO.ISerializable'],
    ]);
    expect(refs(s['App.Model.IDrivable'])).toEqual([
      ['extends', 'IMovable'],
      ['extends', 'ISteerable'],
    ]);
    expect(refs(s['App.Model.Point'])).toEqual([['implements', 'IShape']]);
    expect(refs(s['App.Model.Person'])).toEqual([['extends', 'Entity']]);
  });

  it('records field type references, skipping predefined and framework types', () => {
    expect(refs(s['App.Model.Car.engine'])).toEqual([['field_type', 'Engine']]);
    expect(refs(s['App.Model.Car.wheels'])).toEqual([['field_type', 'Wheel']]);
    expect(refs(s['App.Model.Car.Name'])).toEqual([]);
  });
});

describe('class members · Go', () => {
  const text = read('members.go');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('go', text);
    s = byName(symbols);
  });

  it('records struct fields with exported (public) / unexported (private) visibility and type text', () => {
    expect(member(s, 'Car.Name')).toEqual({ kind: 'field', visibility: 'public', typeText: 'string' });
    expect(member(s, 'Car.engine')).toEqual({ kind: 'field', visibility: 'private', typeText: '*Engine' });
    expect(member(s, 'Car.Wheels')).toEqual({ kind: 'field', visibility: 'public', typeText: '[]Wheel' });
    expect(member(s, 'Car.X')).toEqual({ kind: 'field', visibility: 'public', typeText: 'int' });
    expect(member(s, 'Car.y')).toEqual({ kind: 'field', visibility: 'private', typeText: 'int' });
    expect(member(s, 'Car.Tags')).toEqual({ kind: 'field', visibility: 'public', typeText: 'map[string]Tag' });
    expect(s['Car.Name'].isExported).toBe(true);
    expect(s['Car.engine']).toMatchObject({ isExported: false, metrics: null, startLine: lineOf(text, 'engine  *Engine') });
    expect(symbols[s['Car.engine'].parentIndex].name).toBe('Car');
  });

  it('records struct embedding as kind embeds on the struct, not as fields', () => {
    expect(refs(s.Car).filter(([k]) => k === 'embeds')).toEqual([
      ['embeds', 'Vehicle'],
      ['embeds', 'Base'],
      ['embeds', 'io.Reader'],
    ]);
    expect(s.Car.typeRefs[0].line).toBe(lineOf(text, '\tVehicle'));
    expect(s['Car.Vehicle']).toBeUndefined();
    expect(s['Car.Base']).toBeUndefined();
  });

  it('records field type references, skipping built-ins', () => {
    expect(refs(s['Car.engine'])).toEqual([['field_type', 'Engine']]);
    expect(refs(s['Car.Wheels'])).toEqual([['field_type', 'Wheel']]);
    expect(refs(s['Car.Tags'])).toEqual([['field_type', 'Tag']]);
    expect(refs(s['Car.options'])).toEqual([['field_type', 'pkg.Options']]);
    expect(refs(s['Car.Name'])).toEqual([]);
  });

  it('records interface methods with visibility and result type, and embedded interfaces as embeds', () => {
    expect(member(s, 'Shape.Area')).toEqual({ kind: 'method', visibility: 'public', typeText: 'float64' });
    expect(member(s, 'Shape.Bounds')).toEqual({ kind: 'method', visibility: 'public', typeText: '(Rect, error)' });
    expect(member(s, 'Shape.reset')).toEqual({ kind: 'method', visibility: 'private', typeText: null });
    expect(s['Shape.Area'].metrics).toBeNull();
    expect(refs(s['Shape.Bounds'])).toEqual([['return_type', 'Rect']]);
    expect(refs(s.Shape)).toEqual([
      ['embeds', 'io.Closer'],
      ['embeds', 'Mover'],
    ]);
  });

  it('records method and function result types', () => {
    expect(member(s, 'Car.Start')).toEqual({ kind: 'method', visibility: 'public', typeText: '*Status' });
    expect(refs(s['Car.Start'])).toEqual([['return_type', 'Status']]);
    expect(member(s, 'NewCar')).toEqual({ kind: 'function', visibility: null, typeText: '(*Car, error)' });
    expect(refs(s.NewCar)).toEqual([['return_type', 'Car']]);
  });
});

describe('class members · Rust', () => {
  const text = read('members.rs');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('rust', text);
    s = byName(symbols);
  });

  it('records struct fields with pub visibility (pub(crate) as package, none as private) and type text', () => {
    expect(member(s, 'Car.name')).toEqual({ kind: 'field', visibility: 'public', typeText: 'String' });
    expect(member(s, 'Car.engine')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Engine' });
    expect(member(s, 'Car.wheels')).toEqual({ kind: 'field', visibility: 'package', typeText: 'Vec<Wheel>' });
    expect(member(s, 'Car.tags')).toEqual({ kind: 'field', visibility: 'public', typeText: 'HashMap<String, Tag>' });
    expect(member(s, 'Car.count')).toEqual({ kind: 'field', visibility: 'private', typeText: 'u32' });
    expect(s['Car.name'].isExported).toBe(true);
    expect(s['Car.engine']).toMatchObject({ isExported: false, metrics: null, startLine: lineOf(text, 'engine: Engine') });
    expect(symbols[s['Car.engine'].parentIndex].name).toBe('Car');
  });

  it('records field type references, skipping primitives and std containers', () => {
    expect(refs(s['Car.engine'])).toEqual([['field_type', 'Engine']]);
    expect(refs(s['Car.wheels'])).toEqual([['field_type', 'Wheel']]);
    expect(refs(s['Car.tags'])).toEqual([['field_type', 'Tag']]);
    expect(refs(s['Car.name'])).toEqual([]);
    expect(refs(s['Car.count'])).toEqual([]);
  });

  it('records impl Trait for Type as implements on the type, once per trait', () => {
    expect(refs(s.Car).filter(([k]) => k === 'implements')).toEqual([
      ['implements', 'Drivable'],
      ['implements', 'fmt::Display'],
      ['implements', 'From'],
    ]);
    const display = s.Car.typeRefs.find((r) => r.target === 'fmt::Display');
    expect(display.line).toBe(lineOf(text, 'impl fmt::Display for Car'));
  });

  it('records supertraits as extends on the trait', () => {
    expect(refs(s.Drivable)).toEqual([
      ['extends', 'Movable'],
      ['extends', 'fmt::Debug'],
    ]);
  });

  it('records method visibility and return type text', () => {
    expect(member(s, 'Car.start')).toEqual({ kind: 'method', visibility: 'public', typeText: 'Option<Status>' });
    expect(member(s, 'Car.stop')).toEqual({ kind: 'method', visibility: 'private', typeText: null });
    expect(refs(s['Car.start'])).toEqual([['return_type', 'Status']]);
    const drive = symbols.find((x) => x.qualifiedName === 'Car.drive');
    expect([drive.visibility, drive.typeText]).toEqual(['public', 'Status']);
  });

  it('records free function visibility: pub as public, pub(crate) / pub(super) / pub(in …) as package, none as private (DEADC-006)', () => {
    const fns = byName(parse('rust', 'pub fn a() {}\npub(crate) fn b() {}\npub(super) fn c() {}\npub(in crate::x) fn d() {}\nfn e() {}\n'));
    expect(['a', 'b', 'c', 'd', 'e'].map((n) => [fns[n].kind, fns[n].visibility, fns[n].isExported])).toEqual([
      ['function', 'public', true],
      ['function', 'package', false],
      ['function', 'package', false],
      ['function', 'package', false],
      ['function', 'private', false],
    ]);
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(29); // 29 = Rust function visibility (DEADC-006)
  });

  it('does not invent an owner when the implementing type is not declared in the file', () => {
    expect(s.Remote).toBeUndefined();
    expect(symbols.flatMap((x) => x.typeRefs).filter((r) => r.target === 'Default')).toEqual([]);
  });
});
