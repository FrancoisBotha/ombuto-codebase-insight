// C++ class members and type references (CCPP-006, epic 53 FR-260): base
// classes (access and `virtual` kept in the class's type_text, each base an
// extends reference named as written without template arguments), fields
// (with access, type text and field_type references, template arguments
// included, type parameters and builtins left out), methods (return type text
// and return_type references, also out of line), the return types of member
// prototypes, and `friend class` declarations (raw kind friend) as references
// of the class.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { extractSource } from '../../../../src/worker/parse/extractSymbols.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

const parsed = (text) => {
  const r = extractSource({ language: 'cpp', text, grammars });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r.symbols;
};
const byQn = (symbols) => Object.fromEntries(symbols.map((s) => [s.qualifiedName, s]));
const refs = (s) => s.typeRefs.map((r) => [r.kind, r.target]);

describe('C++ base classes (CCPP-006 AC 1)', () => {
  it('records each base as an extends reference, and the base clause with access and virtual as type_text', () => {
    const s = byQn(
      parsed(
        [
          'namespace geo {',
          'class Shape : public Named, protected virtual Tracked, private ns::Counter<int> {};',
          'struct Plain : Base {};',
          'class Alone {};',
          '}',
          '',
        ].join('\n'),
      ),
    );
    expect(refs(s['geo::Shape'])).toEqual([
      ['extends', 'Named'],
      ['extends', 'Tracked'],
      ['extends', 'ns::Counter'],
    ]);
    expect(s['geo::Shape'].typeRefs.map((r) => r.line)).toEqual([2, 2, 2]);
    expect(s['geo::Shape'].typeText).toBe('public Named, protected virtual Tracked, private ns::Counter<int>');
    expect(refs(s['geo::Plain'])).toEqual([['extends', 'Base']]);
    expect(s['geo::Plain'].typeText).toBe('Base');
    expect(refs(s['geo::Alone'])).toEqual([]);
    expect(s['geo::Alone'].typeText).toBeNull();
  });

  it('records the base of a class template by its name, never a type parameter', () => {
    const s = byQn(parsed('template <class T>\nclass Box : public Holder<T>, public T {\n  T value_;\n};\n'));
    expect(refs(s.Box)).toEqual([['extends', 'Holder']]);
    expect(refs(s['Box::value_'])).toEqual([]);
  });
});

describe('C++ fields (CCPP-006 AC 1)', () => {
  it('records fields with their access, type text and named types (template arguments too)', () => {
    const symbols = parsed(
      [
        'class Scene {',
        '  int count_ = 0;',
        ' public:',
        '  std::vector<std::unique_ptr<Shape>> shapes;',
        '  const Circle *focus = nullptr;',
        '  Circle &main;',
        '  static constexpr double kScale = 2.0;',
        ' protected:',
        '  geo::Point origin_, corner_;',
        '  std::string label_;',
        '};',
        '',
      ].join('\n'),
    );
    const fields = symbols.filter((x) => x.kind === 'field');
    expect(fields.map((f) => [f.qualifiedName, f.visibility, f.isExported, f.typeText])).toEqual([
      ['Scene::count_', 'private', false, 'int'],
      ['Scene::shapes', 'public', true, 'std::vector<std::unique_ptr<Shape>>'],
      ['Scene::focus', 'public', true, 'const Circle *'],
      ['Scene::main', 'public', true, 'Circle &'],
      ['Scene::kScale', 'public', true, 'static constexpr double'],
      ['Scene::origin_', 'protected', false, 'geo::Point'],
      ['Scene::corner_', 'protected', false, 'geo::Point'],
      ['Scene::label_', 'protected', false, 'std::string'],
    ]);
    const s = byQn(symbols);
    expect(s['Scene::count_'].parentIndex).toBe(symbols.indexOf(s.Scene));
    expect(refs(s['Scene::shapes'])).toEqual([
      ['field_type', 'std::vector'],
      ['field_type', 'std::unique_ptr'],
      ['field_type', 'Shape'],
    ]);
    expect(refs(s['Scene::focus'])).toEqual([['field_type', 'Circle']]);
    expect(refs(s['Scene::origin_'])).toEqual([['field_type', 'geo::Point']]);
    expect(refs(s['Scene::kScale'])).toEqual([]);
  });

  it('does not record method prototypes or friend declarations as fields', () => {
    const symbols = parsed('class C {\n  void g();\n  virtual int h() const = 0;\n  friend class F;\n  int x;\n};\n');
    expect(symbols.map((x) => `${x.kind}:${x.qualifiedName}`)).toEqual(['class:C', 'field:C::x']);
  });
});

describe('C++ methods and friends (CCPP-006 AC 1)', () => {
  it('records a method return type as type_text and return_type references, inline and out of line', () => {
    const s = byQn(
      parsed(
        [
          'class Scene {',
          ' public:',
          '  Shape *first() const { return nullptr; }',
          '  void clear() {}',
          '  Scene() {}',
          '};',
          'const Circle *Scene::largest() const { return nullptr; }',
          '',
        ].join('\n'),
      ),
    );
    expect(s['Scene::first']).toMatchObject({ kind: 'method', typeText: 'Shape *' });
    expect(refs(s['Scene::first'])).toEqual([['return_type', 'Shape']]);
    expect(refs(s['Scene::clear'])).toEqual([]);
    expect(s['Scene::Scene'].typeText).toBeNull();
    expect(s['Scene::largest']).toMatchObject({ kind: 'method', typeText: 'const Circle *' });
    expect(refs(s['Scene::largest'])).toEqual([['return_type', 'Circle']]);
  });

  it('gives the class the return types of its member prototypes and its friend classes', () => {
    const s = byQn(
      parsed(
        [
          'class Scene : public Base {',
          ' public:',
          '  Circle *largest() const;',
          '  Circle *smallest() const;',
          '  virtual std::string name() const = 0;',
          '  void add(Shape s);',
          '  friend class Inspector;',
          '  friend struct geo::Loader;',
          '  friend void swap(Scene &a, Scene &b);',
          '};',
          '',
        ].join('\n'),
      ),
    );
    expect(refs(s.Scene)).toEqual([
      ['extends', 'Base'],
      ['return_type', 'Circle'],
      ['return_type', 'std::string'],
      ['friend', 'Inspector'],
      ['friend', 'geo::Loader'],
    ]);
  });
});
