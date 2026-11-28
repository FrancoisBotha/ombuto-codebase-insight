// XLAP-017 (epic 41 §3.4): the error-handling/swallowed-exception rule, audit only.
//
// The XLAP-001 spike rule v3 ported into the catalogue, narrowed: it fires
// only for a catch-all handler that does nothing with the error, whose
// protected code makes a resolved call with a side effect. Every spike excuse
// (comment, optional binding, intent name, value-error-only, cleanup, optional
// import, no side effect, in finally) is an `unless` predicate, backed by the
// intent-signals model of each language family where the excuse is a list
// of names.
//
// Fixtures in tests/fixtures/antipatterns/swallowed-exception/ cover the four
// §3.4 categories for the JS family, Python and Ruby; expected.json lists the
// 1-based start line of each finding per file. The spike's own fixtures moved
// to spike/ beside them and give no catalogue finding: their silent cases are
// excused, and their shown cases call unresolved globals (their ported copies
// in positive.* import the callee and fire).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, CONCEPT_FIELDS, validateRuleFile } from '../../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../../src/shared/antipatterns/engine.js';
import { concepts } from '../../../../src/shared/antipatterns/concepts/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/antipatterns/swallowed-exception');
const RULE_ID = 'error-handling/swallowed-exception';
const CATEGORIES = ['positive', 'negative', 'ambiguous', 'regression'];
const FAMILY_EXT = { js: ['js', 'ts'], python: ['py'], ruby: ['rb'] };
const LANGUAGE_OF = { js: 'javascript', ts: 'typescript', tsx: 'tsx', py: 'python', rb: 'ruby' };
const MODELS = new Set(['User', 'Order', 'AuditLog']);
const RUBY_OPTIONS = Object.freeze({ resolveModel: (specifier) => (MODELS.has(specifier) ? `app/models/${specifier.toLowerCase()}.rb` : null) });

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

function findings(language, text, options = language === 'ruby' ? RUBY_OPTIONS : undefined) {
  return matchBlob({ tree: parse(language, text), language, path: `src/sample.${language}`, text, options, catalogue }).filter((r) => r.rule_id === RULE_ID);
}

const lines = (language, text, options) => findings(language, text, options).map((r) => r.start_line);
const rule = () => catalogue.byId.get(RULE_ID);

describe('the shipped rule', () => {
  it('is in the error-handling catalogue as a reliability rule over Handler, needing a resolved callee', () => {
    const r = rule();
    expect(r).toBeDefined();
    expect(r).toMatchObject({ theme: 'error-handling', category: 'reliability', concept: 'Handler', needs: 'resolved' });
    expect(r.message).toMatch(/fail/i);
    expect(r.replacesSmells).toEqual(expect.arrayContaining(['ruby/swallowed-rescue', 'py/bare-except']));
    expect(catalogue.rulesFor('Handler')).toContain(r);
  });

  it('Handler records carry catchAll, commentKinds and the protected-body span', () => {
    expect(CONCEPT_FIELDS.Handler).toEqual(expect.arrayContaining(['catchAll', 'commentKinds', 'tryBody']));
    const cases = [
      ['javascript', 'try { a(); } catch (e) {\n  // x\n}\n'],
      ['python', 'try:\n    a()\nexcept Exception:\n    # x\n    pass\n'],
      ['ruby', 'begin\n  a\nrescue => e\n  # x\nend\n'],
    ];
    for (const [language, text] of cases) {
      const [h] = concepts(parse(language, text), language, 'Handler');
      expect(h).toMatchObject({ catchAll: true, commentKinds: ['line'] });
      expect(h.commentKinds.length).toBe(1);
      expect(h.tryBody).toEqual(expect.objectContaining({ start: expect.any(Number), end: expect.any(Number) }));
      expect(text.slice(h.tryBody.start, h.tryBody.end)).toContain('a');
    }
    const [block] = concepts(parse('javascript', 'try { a(); } catch (e) { /* x */ }\n'), 'javascript', 'Handler');
    expect(block.commentKinds).toEqual(['block']);
  });
});

describe('AC1: every spike excuse is an unless predicate backed by the intent-signals model', () => {
  // A synthetic catch-all Handler that fires, plus the Call records its
  // protected body holds (as the engine's `inside` would report them).
  const SPAN = { start: 10, end: 50, startLine: 2, endLine: 2 };
  const base = (over = {}) => ({
    kind: 'Handler', language: 'python', startLine: 3, endLine: 4, start: 51, end: 70, unresolved: [],
    caughtTypes: ['Exception'], bareCatchAll: false, catchAll: true, binding: 'e', optionalBinding: false,
    statements: ['pass'], hasComment: false, commentKinds: [], bindingUsed: false,
    tryCalls: ['insert'], tryStatementCount: 1, tryImportsOnly: false, tryBody: SPAN, inCleanup: false,
    enclosingFunction: 'save', ...over,
  });
  const call = (calleeName, over = {}) => ({
    kind: 'Call', language: 'python', startLine: 2, endLine: 2, start: 20, end: 40, unresolved: [],
    callee: `db.${calleeName}`, calleeName, resolution: 'resolved', ...over,
  });
  const ctx = (calls) => ({ inside: (s, kind) => (kind === 'Call' && s === SPAN ? calls : []), enclosing: () => [] });
  const fires = (h, calls = [call('insert')]) => rule().matches(h, ctx(calls));

  it('the base handler fires', () => {
    expect(fires(base())).toBe(true);
  });

  it.each([
    ['comment', { hasComment: true, commentKinds: ['line'] }, undefined],
    ['optional binding', { binding: null, optionalBinding: true }, undefined],
    ['intent name', { binding: '_ignored' }, undefined],
    ['value-error-only', { caughtTypes: ['ValueError', 'json.JSONDecodeError'] }, undefined],
    ['cleanup', { tryCalls: ['close'] }, [call('close')]],
    ['optional import', { tryImportsOnly: true }, undefined],
    ['no side effect', { tryCalls: ['loads'] }, [call('loads', { callee: 'json.loads' })]],
    ['in finally', { inCleanup: true }, undefined],
  ])('%s silences it', (_excuse, over, calls) => {
    expect(fires(base(over), calls)).toBe(false);
  });

  it('each excuse is its own unless predicate, and the list-shaped ones reference the intent-signals model', () => {
    const text = JSON.stringify(rule().unless);
    for (const ref of ['intentSignals.comments', 'intentSignals.intentNames', 'intentSignals.valueErrorTypes', 'intentSignals.cleanupCalls', 'intentSignals.noSideEffects']) {
      expect(text).toContain(ref);
    }
    for (const f of ['optionalBinding', 'tryImportsOnly', 'inCleanup']) expect(text).toContain(`"field":"${f}"`);
    expect(rule().unless.length).toBeGreaterThanOrEqual(8);
  });

  it.each(['js', 'python', 'ruby'])('the %s model holds the intent signals the excuses read', (family) => {
    const model = JSON.parse(fs.readFileSync(path.join(root, `src/shared/antipatterns/models/${family}.json`), 'utf8'));
    const s = model.intentSignals;
    for (const k of ['comments', 'intentNames', 'cleanupCalls', 'noSideEffects']) expect(s[k].length).toBeGreaterThan(0);
    if (family !== 'js') expect(s.valueErrorTypes.length).toBeGreaterThan(0); // JS catches are untyped
  });

  it('an unknown excuse is silence', () => {
    expect(fires(base({ unresolved: ['binding'] }))).toBe(false);
    expect(fires(base(), [call('insert', { unresolved: ['calleeName'] })])).toBe(false);
  });

  it.each([
    ['javascript', 'comment', 'import { db } from "./db";\ntry { db.insert(1); } catch (e) { // fine\n}\n'],
    ['javascript', 'intent name', 'import { db } from "./db";\ntry { db.insert(1); } catch (_e) {}\n'],
    ['javascript', 'optional binding', 'import { db } from "./db";\ntry { db.insert(1); } catch {}\n'],
    ['javascript', 'cleanup', 'import fs from "node:fs";\ntry { fs.closeSync(3); fs.unlinkSync("x"); } catch (e) {}\n'],
    ['javascript', 'no side effect', 'import path from "node:path";\ntry { path.resolve("x"); } catch (e) {}\n'],
    ['javascript', 'in finally', 'import { db } from "./db";\ntry { go(); } finally { try { db.insert(1); } catch (e) {} }\n'],
    ['python', 'comment beside', 'import db\ntry:\n    db.insert(1)\n# deliberate\nexcept Exception:\n    pass\n'],
    ['python', 'intent name', 'import db\ntry:\n    db.insert(1)\nexcept Exception as _:\n    pass\n'],
    ['python', 'cleanup', 'import os\ntry:\n    os.close(3)\nexcept Exception:\n    pass\n'],
    ['python', 'no side effect', 'import json\ntry:\n    json.loads("1")\nexcept Exception:\n    pass\n'],
    ['python', 'in finally', 'import db\ntry:\n    go()\nfinally:\n    try:\n        db.insert(1)\n    except Exception:\n        pass\n'],
    ['ruby', 'comment', 'begin\n  Order.create!(a: 1)\nrescue => e\n  # first one wins\nend\n'],
    ['ruby', 'optional binding', 'begin\n  Order.create!(a: 1)\nrescue\nend\n'],
    ['ruby', 'intent name', 'begin\n  Order.create!(a: 1)\nrescue => _err\nend\n'],
    ['ruby', 'no side effect', 'begin\n  User.find(1)\nrescue => e\nend\n'],
    ['ruby', 'in ensure', 'begin\n  go\nensure\n  begin\n    Order.create!(a: 1)\n  rescue => e\n  end\nend\n'],
  ])('%s: %s keeps a real handler silent', (language, _excuse, text) => {
    expect(lines(language, text)).toEqual([]);
  });
});

describe('AC2: fires only for a catch-all handler whose protected code makes a resolved side-effecting call', () => {
  it.each([
    ['javascript', 'import { db } from "./db";\nfunction f() {\n  try { db.insert(1); } catch (e) {}\n}\n', [3]],
    ['typescript', 'import { db } from "./db";\nfunction f(): void {\n  try { db.insert(1); } catch (e) {}\n}\n', [3]],
    ['tsx', 'import { db } from "./db";\nfunction f() {\n  try { db.insert(1); } catch (e) {}\n  return <div />;\n}\n', [3]],
    ['python', 'import db\ndef f():\n    try:\n        db.insert(1)\n    except Exception:\n        pass\n', [5]],
    ['python', 'from db import insert\ndef f():\n    try:\n        insert(1)\n    except:\n        pass\n', [5]],
    ['ruby', 'def f\n  Order.create!(a: 1)\nrescue => e\nend\n', [3]],
    ['ruby', 'def f\n  Order.create!(a: 1)\nrescue StandardError => e\n  nil\nend\n', [3]],
  ])('%s: fires', (language, text, expected) => {
    expect(lines(language, text)).toEqual(expected);
  });

  it.each([
    ['python', 'a narrow handler', 'import db\ntry:\n    db.insert(1)\nexcept (TimeoutError, ConnectionError) as e:\n    pass\n'],
    ['ruby', 'a narrow rescue', 'begin\n  Order.create!(a: 1)\nrescue ActiveRecord::RecordInvalid => e\nend\n'],
    ['javascript', 'an unresolved callee', 'try { db.insert(1); } catch (e) {}\n'],
    ['python', 'an unresolved callee', 'try:\n    db.insert(1)\nexcept Exception:\n    pass\n'],
    ['ruby', 'a receiver that is not a model', 'begin\n  Invoice.create!(a: 1)\nrescue => e\nend\n'],
    ['javascript', 'a handler that does something', 'import { db } from "./db";\ntry { db.insert(1); } catch (e) { report(e); }\n'],
    ['javascript', 'a fallback handler', 'import { db } from "./db";\nfunction f() { try { return db.load(1); } catch (e) { return null; } }\n'],
    ['javascript', 'a call only inside a nested function', 'import { db } from "./db";\ntry { later(() => db.insert(1)); } catch (e) {}\n'],
    ['javascript', 'an empty try', 'try { } catch (e) {}\n'],
  ])('%s: silent for %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });

  it('Ruby is silent without model resolution', () => {
    expect(lines('ruby', 'begin\n  Order.create!(a: 1)\nrescue => e\nend\n', {})).toEqual([]);
  });

  it('the finding names the resolved call as evidence, with no source text, and is resolved', () => {
    const [row] = findings('javascript', 'import { secretStore } from "./db";\nfunction f() {\n  try { secretStore.insert("hunter2"); } catch (e) {}\n}\n');
    expect(row.basis).toBe('resolved');
    expect(row.evidence[0]).toMatchObject({ kind: 'Handler', bareCatchAll: true });
    expect(row.evidence).toContainEqual(expect.objectContaining({ kind: 'Call', callee: 'secretStore.insert', calleeName: 'insert' }));
    expect(JSON.stringify(row)).not.toContain('hunter2');
  });

  it('the anchor depends on the call, not on lines', () => {
    const a = findings('javascript', 'import { db } from "./db";\nfunction f() {\n  try { db.insert(1); } catch (e) {}\n}\n')[0];
    const b = findings('javascript', 'import { db } from "./db";\n\n\nfunction f() {\n  try { db.insert(2); } catch (e) {}\n}\n')[0];
    const c = findings('javascript', 'import { db } from "./db";\nfunction f() {\n  try { db.update(1); } catch (e) {}\n}\n')[0];
    expect(a.anchor).toBe(b.anchor);
    expect(a.anchor).not.toBe(c.anchor);
  });
});

describe('the contains predicate', () => {
  it('validates the span field and the inner predicates', () => {
    const r = { ...JSON.parse(JSON.stringify(rule())) };
    delete r.matches;
    const file = (where) => ({ theme: 'error-handling', version: 1, rules: [{ ...r, where }] });
    expect(validateRuleFile(file([{ contains: 'Call', in: 'tryBody', where: [{ field: 'resolution', op: 'eq', value: 'resolved' }] }]))).toEqual([]);
    expect(validateRuleFile(file([{ contains: 'Call', in: 'tryBodee', where: [] }])).join('\n')).toMatch(/tryBodee/);
    expect(validateRuleFile(file([{ contains: 'Call', in: 'tryBody', where: [{ field: 'loopKind', op: 'eq', value: 'for' }] }])).join('\n')).toMatch(/loopKind/);
  });
});

describe('AC3: catalogue fixtures pass; maturity stays audit', () => {
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected.json'), 'utf8'));

  it('has positive, negative, ambiguous and regression fixtures for every language family', () => {
    const files = Object.keys(expected);
    for (const [family, exts] of Object.entries(FAMILY_EXT)) {
      for (const cat of CATEGORIES) {
        expect(files.some((f) => f.startsWith(`${cat}.`) && exts.includes(f.split('.').pop())), `${cat} fixture for ${family}`).toBe(true);
      }
    }
  });

  for (const [file, want] of Object.entries(expected)) {
    it(`${file}: reports exactly the expected lines`, () => {
      const text = fs.readFileSync(path.join(FIXTURES, file), 'utf8');
      const language = LANGUAGE_OF[file.split('.').pop()];
      expect(lines(language, text)).toEqual(want);
      if (/^(ambiguous|negative|regression)\./.test(file)) expect(want).toEqual([]);
    });
  }

  it('the spike fixtures were moved beside the catalogue fixtures and give no catalogue finding', () => {
    const spike = path.join(FIXTURES, 'spike');
    for (const file of ['shown.js', 'silent.js', 'shown.py', 'silent.py']) {
      const text = fs.readFileSync(path.join(spike, file), 'utf8');
      expect(lines(LANGUAGE_OF[file.split('.').pop()], text), file).toEqual([]);
    }
    expect(fs.existsSync(path.join(FIXTURES, 'shown.js'))).toBe(false);
  });

  it('maturity stays audit for every language', () => {
    for (const l of catalogue.languages) expect(catalogue.maturityOf(RULE_ID, l)).toBe('audit');
    const maturity = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/antipatterns/maturity.json'), 'utf8'));
    for (const e of maturity.entries.filter((x) => x.rule === RULE_ID)) expect(e.maturity).toBe('audit');
  });
});
