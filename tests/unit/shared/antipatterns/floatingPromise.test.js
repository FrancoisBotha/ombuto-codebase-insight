// XLAP-012 (epic 41 §3.4): the async/floating-promise rule.
//
// Fires when a call is resolved as async (an async function declared in the
// same file, or an API in the family's `asyncApis` model) and its result is
// discarded in statement position inside a function: not awaited, returned,
// assigned, passed on or given `.then` / `.catch`. Silent for `void p`, kept
// values, top-level module code, event-handler registration and
// `asyncio.create_task` kept in a variable, and whenever async-ness can't be
// resolved. Fixtures in tests/fixtures/antipatterns/floating-promise/ cover
// the four §3.4 categories for the JS family and Python; expected.json lists
// the 1-based line of each finding (the call) per file.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, MODELS_DIR } from '../../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../../src/shared/antipatterns/engine.js';
import { concepts } from '../../../../src/shared/antipatterns/concepts/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/antipatterns/floating-promise');
const RULE_ID = 'async/floating-promise';
const CATEGORIES = ['positive', 'negative', 'ambiguous', 'regression'];
const FAMILY_EXT = { js: ['js', 'ts'], python: ['py'] };
const LANGUAGE_OF = { js: 'javascript', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby' };

let grammars;
let catalogue;
const trees = [];

beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  catalogue = loadAntipatternCatalogue({ includeRemoved: true }); // XLAP-019 removed this rule from some languages; its fixtures stay the record
});

afterAll(() => {
  for (const t of trees.splice(0)) t.delete();
});

function parse(language, text) {
  const tree = grammars.parse(language, text);
  trees.push(tree);
  return tree;
}

function findings(language, text) {
  const tree = parse(language, text);
  return matchBlob({ tree, language, path: `src/sample.${language}`, text, catalogue }).filter((r) => r.rule_id === RULE_ID);
}

const lines = (language, text) => findings(language, text).map((r) => r.start_line);

const callsOf = (language, text) => concepts(parse(language, text), language, 'Call');

describe('the shipped rule', () => {
  it('is in the async catalogue as a reliability rule over Call', () => {
    const r = catalogue.byId.get(RULE_ID);
    expect(r).toBeDefined();
    expect(r).toMatchObject({ theme: 'async', category: 'reliability', concept: 'Call' });
    expect(r.message).toMatch(/error/i);
    expect(r.fix).toMatch(/await/);
  });

  it('maturity stays audit for every language', () => {
    for (const l of catalogue.languages) expect(catalogue.maturityOf(RULE_ID, l)).toBe('audit');
  });

  it('records a harness run in its notes', () => {
    expect(catalogue.byId.get(RULE_ID).notes).toMatch(/Harness run \(\d{4}-\d{2}-\d{2}\)/);
    expect(catalogue.byId.get(RULE_ID).notes).toMatch(/label\.mjs/);
  });

  it('its text hint matches every modelled async API, so the hint never hides a finding', () => {
    const hint = new RegExp(catalogue.byId.get(RULE_ID).textHint, 'u');
    for (const file of ['js.json', 'python.json']) {
      const model = JSON.parse(fs.readFileSync(path.join(MODELS_DIR, file), 'utf8'));
      expect(model.asyncApis.length).toBeGreaterThan(0);
      for (const api of model.asyncApis) expect(hint.test(api.replace(/^global:/, '')), `${file}: ${api}`).toBe(true);
    }
    expect(hint.test('async function f() {}')).toBe(true);
    expect(hint.test('async def f():')).toBe(true);
  });

  it('stores no source text in its rows', () => {
    const rows = findings('javascript', 'async function save(x) {}\nfunction f() {\n  save("SECRET_LITERAL");\n}\n');
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain('SECRET_LITERAL');
  });
});

describe('the Call concept: calleeAsync, api and handlerOf', () => {
  it('JS: same-file async functions, methods and imported / global APIs', () => {
    const text = [
      "import { writeFile } from 'node:fs/promises';",
      'async function a() {}',
      'function b() {}',
      'class C { async m() {} n() { this.m(); a(); b(); writeFile("x", ""); fetch("/"); } }',
    ].join('\n');
    const byCallee = Object.fromEntries(callsOf('javascript', text).map((c) => [c.callee, c]));
    expect(byCallee['this.m'].calleeAsync).toBe(true);
    expect(byCallee.a.calleeAsync).toBe(true);
    expect(byCallee.b.calleeAsync).toBe(false);
    expect(byCallee.writeFile.api).toBe('fs/promises:writeFile');
    expect(byCallee.fetch.api).toBe('global:fetch');
    expect(byCallee.a.handlerOf).toEqual([]);
  });

  it('JS: handlerOf names the registration call a callback is passed to', () => {
    const text = 'function f(el) {\n  el.addEventListener("click", () => { g(); });\n}\nfunction h() { g(); }\nbus.on("x", h);\n';
    const calls = callsOf('javascript', text).filter((c) => c.callee === 'g');
    expect(calls.map((c) => c.handlerOf)).toEqual([['addEventListener'], ['on']]);
  });

  it('Python: same-file coroutines, self methods and imported APIs', () => {
    const text = [
      'import asyncio',
      'async def a(): pass',
      'def b(): pass',
      'class C:',
      '    async def m(self): pass',
      '    def n(self):',
      '        self.m()',
      '        a()',
      '        b()',
      '        asyncio.sleep(1)',
    ].join('\n');
    const byCallee = Object.fromEntries(callsOf('python', text).map((c) => [c.callee, c]));
    expect(byCallee['self.m'].calleeAsync).toBe(true);
    expect(byCallee.a.calleeAsync).toBe(true);
    expect(byCallee.b.calleeAsync).toBe(false);
    expect(byCallee['asyncio.sleep'].api).toBe('asyncio:sleep');
  });
});

describe('AC1: fires only when the callee is resolved as async and the result is discarded in statement position', () => {
  it.each([
    ['javascript', 'a same-file async function', 'async function save() {}\nfunction f() {\n  save();\n}\n', [3]],
    ['javascript', 'an async arrow bound with const', 'const save = async () => {};\nfunction f() {\n  save();\n}\n', [3]],
    ['javascript', 'an async method through this', 'class S {\n  async save() {}\n  run() {\n    this.save();\n  }\n}\n', [4]],
    ['javascript', 'a modelled import', "import fs from 'node:fs/promises';\nexport function f() {\n  fs.unlink('x');\n}\n", [3]],
    ['javascript', 'the global fetch', 'export async function f() {\n  fetch("/ping");\n}\n', [2]],
    ['typescript', 'a typed async function', 'async function save(x: number): Promise<void> {}\nexport function f() {\n  save(1);\n}\n', [3]],
    ['tsx', 'an async call in a component', 'async function load() {}\nexport function C() {\n  load();\n  return <div />;\n}\n', [3]],
    ['python', 'a same-file coroutine', 'async def save():\n    pass\n\ndef f():\n    save()\n', [5]],
    ['python', 'asyncio.sleep without await', 'import asyncio\n\nasync def f():\n    asyncio.sleep(1)\n', [4]],
    ['python', 'asyncio.create_task discarded', 'import asyncio\n\nasync def job():\n    pass\n\nasync def f():\n    asyncio.create_task(job())\n', [7]],
  ])('%s: %s', (language, _what, text, expected) => {
    expect(lines(language, text)).toEqual(expected);
  });

  it.each([
    ['javascript', 'a sync same-file function', 'function save() {}\nfunction f() {\n  save();\n}\n'],
    ['javascript', 'an unresolved callee', "import { save } from './store.js';\nfunction f() {\n  save();\n}\n"],
    ['javascript', 'an unknown receiver', 'function f(db) {\n  db.save();\n}\n'],
    ['javascript', 'a parameter named like the global', 'function f(fetch) {\n  fetch("/x");\n}\n'],
    ['javascript', 'an async generator', 'async function* g() {}\nfunction f() {\n  g();\n}\n'],
    ['javascript', 'a let binding that may be reassigned', 'let save = async () => {};\nfunction f() {\n  save();\n}\n'],
    ['javascript', 'an awaited call', 'async function save() {}\nasync function f() {\n  await save();\n}\n'],
    ['python', 'a sync same-file function', 'def save():\n    pass\n\ndef f():\n    save()\n'],
    ['python', 'an unknown receiver', 'def f(db):\n    db.save()\n'],
    ['python', 'an awaited call', 'async def save():\n    pass\n\nasync def f():\n    await save()\n'],
    ['ruby', 'a language with no async model', 'def f\n  save\nend\n'],
  ])('%s: silent for %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });
});

describe('AC2: silent for void p, kept values, top-level code, event-handler registration and a kept create_task', () => {
  const save = 'async function save() {}\n';
  it.each([
    ['javascript', 'void p', `${save}function f() {\n  void save();\n}\n`],
    ['javascript', 'a kept value', `${save}function f() {\n  const t = save();\n  return t;\n}\n`],
    ['javascript', 'an assigned value', `${save}function f(o) {\n  o.p = save();\n}\n`],
    ['javascript', 'a returned value', `${save}function f() {\n  return save();\n}\n`],
    ['javascript', 'an arrow expression body', `${save}const f = () => save();\n`],
    ['javascript', 'a value passed on', `${save}function f() {\n  Promise.allSettled([save()]).then(() => {});\n}\n`],
    ['javascript', '.then / .catch', `${save}function f() {\n  save().catch(() => {});\n  save().then(() => {});\n}\n`],
    ['javascript', 'top-level module code', `${save}save();\n`],
    ['javascript', 'an inline event handler', `${save}function f(el) {\n  el.addEventListener('click', () => { save(); });\n}\n`],
    ['javascript', 'a named event handler', `${save}function onData() {\n  save();\n}\nexport function wire(bus) {\n  bus.on('data', onData);\n}\n`],
    ['python', 'asyncio.create_task kept in a variable', 'import asyncio\n\nasync def job():\n    pass\n\nasync def f():\n    t = asyncio.create_task(job())\n    await t\n'],
    ['python', 'a task kept in a set', 'import asyncio\n\nasync def job():\n    pass\n\nasync def f(tasks):\n    tasks.add(asyncio.create_task(job()))\n'],
    ['python', 'top-level module code', 'async def job():\n    pass\n\njob()\n'],
    ['python', 'a done callback', 'async def job():\n    pass\n\ndef on_done(fut):\n    job()\n\ndef wire(fut):\n    fut.add_done_callback(on_done)\n'],
  ])('%s: %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });
});

describe('AC3: fixtures in all four categories for the JS family and Python', () => {
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected.json'), 'utf8'));
  const files = fs.readdirSync(FIXTURES).filter((f) => f !== 'expected.json').sort();

  it.each(Object.entries(FAMILY_EXT))('%s has a fixture in every category', (_family, exts) => {
    for (const c of CATEGORIES) expect(files.some((f) => exts.some((e) => f === `${c}.${e}`))).toBe(true);
  });

  it('every fixture file has an expected entry, and ambiguous / negative / regression files expect none', () => {
    expect(Object.keys(expected).sort()).toEqual(files);
    for (const [file, want] of Object.entries(expected)) {
      if (!file.startsWith('positive.')) expect(want).toEqual([]);
      else expect(want.length).toBeGreaterThan(0);
    }
  });

  it.each(files)('%s', (file) => {
    const language = LANGUAGE_OF[path.extname(file).slice(1)];
    const text = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
    expect(lines(language, text)).toEqual(expected[file]);
  });
});
