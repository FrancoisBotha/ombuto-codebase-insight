// Class members and type references (CDIAG-003, epic 17 FR-108): per-language
// fixtures in tests/fixtures/parse/classes/ for TS, TSX, JS and Python. Fields
// and properties become raw_symbol rows (kind field / property) with
// visibility and the declared type text as written; extends / implements /
// field types / return types become type references on the owning symbol.
// Unannotated members get no type text and no type references.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/classes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python'] });
});

const parse = (language, text) => {
  const r = extractSource({ language, text, grammars });
  expect(r.status, r.error).toBe('parsed');
  return r.symbols;
};
/** Symbols by qualified name; a get/set pair shares a name, so the last one wins here. */
const byName = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const refs = (sym) => sym.typeRefs.map((r) => [r.kind, r.target]);
const member = (s, name) => ({ kind: s[name].kind, visibility: s[name].visibility, typeText: s[name].typeText });

describe('class members · TypeScript', () => {
  const text = read('members.ts');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('typescript', text);
    s = byName(symbols);
  });

  it('records class fields with visibility (public/private/protected/#private) and type text as written', () => {
    expect(member(s, 'Car.name')).toEqual({ kind: 'field', visibility: 'public', typeText: 'string' });
    expect(member(s, 'Car.engine')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Engine' });
    expect(member(s, 'Car.wheels')).toEqual({ kind: 'field', visibility: 'protected', typeText: 'Wheel[]' });
    expect(member(s, 'Car.#secret')).toEqual({ kind: 'field', visibility: 'private', typeText: null });
    expect(member(s, 'Car.tags')).toEqual({ kind: 'field', visibility: 'public', typeText: 'Map<string, Tag>' });
    expect(member(s, 'Car.count')).toEqual({ kind: 'field', visibility: 'public', typeText: null });
    expect(member(s, 'Car.payload')).toEqual({ kind: 'field', visibility: 'public', typeText: 'T' });
    expect(member(s, 'Car.declared')).toEqual({ kind: 'field', visibility: 'public', typeText: null });
    expect(symbols[s['Car.engine'].parentIndex].name).toBe('Car');
    expect(s['Car.engine']).toMatchObject({ startLine: lineOf(text, 'private engine'), endLine: lineOf(text, 'private engine'), metrics: null, isExported: false });
  });

  it('records constructor parameter properties as fields of the class, not plain parameters', () => {
    expect(member(s, 'Car.owner')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Owner' });
    expect(member(s, 'Car.plate')).toEqual({ kind: 'field', visibility: 'public', typeText: 'string' });
    expect(symbols[s['Car.owner'].parentIndex].qualifiedName).toBe('Car');
    expect(s['Car.label']).toBeUndefined();
    expect(s['Car.constructor.owner']).toBeUndefined();
  });

  it('records get / set accessors as properties with their type, keeping function metrics', () => {
    const speed = symbols.filter((x) => x.qualifiedName === 'Car.speed');
    expect(speed.map((x) => [x.kind, x.visibility, x.typeText, x.startLine])).toEqual([
      ['property', 'public', 'Speed', lineOf(text, 'get speed')],
      ['property', 'public', 'Speed', lineOf(text, 'set speed')],
    ]);
    expect(speed[0].metrics).toMatchObject({ paramCount: 0, decisionPoints: 0 });
    expect(refs(speed[0])).toEqual([['field_type', 'Speed']]);
  });

  it('records method visibility and return type text; an unannotated method gets none', () => {
    expect(member(s, 'Car.start')).toEqual({ kind: 'method', visibility: 'private', typeText: 'Promise<Status>' });
    expect(member(s, 'Car.serialize')).toEqual({ kind: 'method', visibility: 'public', typeText: 'string' });
    expect(member(s, 'Car.describe')).toEqual({ kind: 'method', visibility: 'public', typeText: null });
    expect(member(s, 'Car.constructor')).toEqual({ kind: 'method', visibility: 'public', typeText: null });
    expect(member(s, 'Car.onTick')).toEqual({ kind: 'method', visibility: 'public', typeText: 'Tick' });
    expect(s.build).toMatchObject({ kind: 'function', visibility: null, typeText: 'Car<Spec>' });
  });

  it('records extends and implements on the class, and extends on an interface', () => {
    expect(refs(s.Car)).toEqual([
      ['extends', 'Vehicle'],
      ['implements', 'Named'],
      ['implements', 'Comparable'],
    ]);
    expect(s.Car.typeRefs.every((r) => r.line === lineOf(text, 'export class Car'))).toBe(true);
    expect(refs(s.Named)).toEqual([['extends', 'Serializable']]);
    expect(refs(s.Vehicle)).toEqual([]);
  });

  it('records field and return type references by name, skipping built-ins and type parameters', () => {
    expect(refs(s['Car.engine'])).toEqual([['field_type', 'Engine']]);
    expect(s['Car.engine'].typeRefs[0].line).toBe(lineOf(text, 'private engine'));
    expect(refs(s['Car.wheels'])).toEqual([['field_type', 'Wheel']]);
    expect(refs(s['Car.tags'])).toEqual([['field_type', 'Tag']]);
    expect(refs(s['Car.owner'])).toEqual([['field_type', 'Owner']]);
    expect(refs(s['Car.payload'])).toEqual([]);
    expect(refs(s['Car.name'])).toEqual([]);
    expect(refs(s['Car.start'])).toEqual([['return_type', 'Status']]);
    expect(refs(s['Car.onTick'])).toEqual([['return_type', 'Tick']]);
    expect(refs(s.build)).toEqual([
      ['return_type', 'Car'],
      ['return_type', 'Spec'],
    ]);
  });

  it('gives unannotated members no guessed type and no type references', () => {
    for (const name of ['Car.#secret', 'Car.count', 'Car.untyped', 'Car.declared', 'Car.describe', 'Car.constructor']) {
      expect(s[name].typeText, name).toBeNull();
      expect(s[name].typeRefs, name).toEqual([]);
    }
  });
});

describe('class members · TSX', () => {
  const text = read('members.tsx');
  let s;
  beforeAll(() => {
    s = byName(parse('tsx', text));
  });

  it('records fields, return types and heritage in a TSX component class', () => {
    expect(refs(s.Header)).toEqual([
      ['extends', 'React.Component'],
      ['implements', 'Focusable'],
    ]);
    expect(member(s, 'Header.ref')).toEqual({ kind: 'field', visibility: 'private', typeText: 'HTMLElement | null' });
    expect(refs(s['Header.ref'])).toEqual([['field_type', 'HTMLElement']]);
    expect(member(s, 'Header.state')).toEqual({ kind: 'field', visibility: 'public', typeText: 'State' });
    expect(member(s, 'Header.render')).toEqual({ kind: 'method', visibility: 'public', typeText: 'JSX.Element' });
    expect(refs(s['Header.render'])).toEqual([['return_type', 'JSX.Element']]);
  });
});

describe('class members · JavaScript', () => {
  const text = read('members.js');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('javascript', text);
    s = byName(symbols);
  });

  it('records class fields (#private is private) with no type text', () => {
    expect(member(s, 'Widget.size')).toEqual({ kind: 'field', visibility: 'public', typeText: null });
    expect(member(s, 'Widget.#hidden')).toEqual({ kind: 'field', visibility: 'private', typeText: null });
    expect(member(s, 'Widget.registry')).toEqual({ kind: 'field', visibility: 'public', typeText: null });
    expect(member(s, 'Widget.label')).toEqual({ kind: 'field', visibility: 'public', typeText: null });
    expect(member(s, 'Widget.area')).toEqual({ kind: 'property', visibility: 'public', typeText: null });
    expect(member(s, 'Widget.render')).toEqual({ kind: 'method', visibility: 'public', typeText: null });
    expect(member(s, 'Widget.onClick')).toEqual({ kind: 'method', visibility: 'public', typeText: null });
    expect(symbols[s['Widget.size'].parentIndex].name).toBe('Widget');
  });

  it('records extends, and no other type references', () => {
    expect(refs(s.Widget)).toEqual([['extends', 'Base']]);
    expect(s.Widget.typeRefs[0].line).toBe(lineOf(text, 'class Widget'));
    expect(refs(s.Panel)).toEqual([['extends', 'mixins.Layout']]);
    const others = symbols.filter((x) => x.kind !== 'class').flatMap((x) => x.typeRefs);
    expect(others).toEqual([]);
  });
});

describe('class members · Python', () => {
  const text = read('members.py');
  let symbols;
  let s;
  beforeAll(() => {
    symbols = parse('python', text);
    s = byName(symbols);
  });

  it('records base classes as extends (keyword arguments such as metaclass are not bases)', () => {
    expect(refs(s.Account)).toEqual([
      ['extends', 'Base'],
      ['extends', 'models.Auditable'],
    ]);
    expect(s.Account.typeRefs[0].line).toBe(lineOf(text, 'class Account'));
    expect(refs(s.Base)).toEqual([]);
  });

  it('records annotated and plain class attributes as fields with type text as written', () => {
    expect(member(s, 'Account.owner')).toEqual({ kind: 'field', visibility: 'public', typeText: '"User"' });
    expect(member(s, 'Account.balance')).toEqual({ kind: 'field', visibility: 'public', typeText: 'float' });
    expect(member(s, 'Account.tags')).toEqual({ kind: 'field', visibility: 'public', typeText: 'list[Tag]' });
    expect(member(s, 'Account._cache')).toEqual({ kind: 'field', visibility: 'protected', typeText: null });
    expect(member(s, 'Account.__lock')).toEqual({ kind: 'field', visibility: 'private', typeText: 'Optional[Lock]' });
    expect(member(s, 'Account.limit')).toEqual({ kind: 'field', visibility: 'public', typeText: 'ClassVar[int]' });
    expect(s['Account.balance']).toMatchObject({ startLine: lineOf(text, 'balance: float'), isExported: false, hasDoc: false, metrics: null });
  });

  it('records self.x assignments in __init__ as fields of the class, once per name', () => {
    expect(member(s, 'Account.history')).toEqual({ kind: 'field', visibility: 'public', typeText: 'list[Entry]' });
    expect(s['Account.history'].startLine).toBe(lineOf(text, 'self.history: list[Entry]'));
    expect(member(s, 'Account._pending')).toEqual({ kind: 'field', visibility: 'protected', typeText: null });
    expect(member(s, 'Account.__token')).toEqual({ kind: 'field', visibility: 'private', typeText: null });
    expect(symbols[s['Account.history'].parentIndex].qualifiedName).toBe('Account');
    // `owner` is declared on the class and assigned in __init__: one field, the class-level one
    expect(symbols.filter((x) => x.name === 'owner')).toHaveLength(1);
    expect(symbols.filter((x) => x.name === 'history')).toHaveLength(1);
    // assigned in a nested function, not in __init__ itself
    expect(symbols.find((x) => x.name === 'ignored')).toBeUndefined();
  });

  it('maps leading-underscore naming to method visibility and records annotated return types', () => {
    expect(member(s, 'Account.__init__')).toEqual({ kind: 'method', visibility: 'public', typeText: null });
    expect(member(s, 'Account.deposit')).toEqual({ kind: 'method', visibility: 'public', typeText: 'Receipt' });
    expect(member(s, 'Account._audit')).toEqual({ kind: 'method', visibility: 'protected', typeText: null });
    expect(member(s, 'Account.__repr__')).toEqual({ kind: 'method', visibility: 'public', typeText: 'str' });
    expect(member(s, 'Account.total')).toEqual({ kind: 'property', visibility: 'public', typeText: 'Optional[Money]' });
    expect(s['Account.total'].metrics).toMatchObject({ paramCount: 0 });
    expect(s.open_account).toMatchObject({ kind: 'function', visibility: null, typeText: '"Account"' });
  });

  it('records field and return type references, reading string forward references and skipping built-ins', () => {
    expect(refs(s['Account.owner'])).toEqual([['field_type', 'User']]);
    expect(refs(s['Account.tags'])).toEqual([['field_type', 'Tag']]);
    expect(refs(s['Account.__lock'])).toEqual([['field_type', 'Lock']]);
    expect(refs(s['Account.history'])).toEqual([['field_type', 'Entry']]);
    expect(refs(s['Account.balance'])).toEqual([]);
    expect(refs(s['Account.limit'])).toEqual([]);
    expect(refs(s['Account.deposit'])).toEqual([['return_type', 'Receipt']]);
    expect(s['Account.deposit'].typeRefs[0].line).toBe(lineOf(text, 'def deposit'));
    expect(refs(s['Account.__repr__'])).toEqual([]);
    expect(refs(s['Account.total'])).toEqual([['field_type', 'Money']]);
    expect(refs(s.open_account)).toEqual([['return_type', 'Account']]);
  });

  it('gives unannotated members no guessed type and no type references', () => {
    for (const name of ['Account._cache', 'Account._pending', 'Account.__token', 'Account.__init__', 'Account._audit']) {
      expect(s[name].typeText, name).toBeNull();
      expect(s[name].typeRefs, name).toEqual([]);
    }
  });
});
