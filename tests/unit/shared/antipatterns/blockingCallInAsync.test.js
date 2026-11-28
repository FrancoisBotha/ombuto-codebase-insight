// XLAP-013 (epic 41 §3.4): the async/blocking-call-in-async rule.
//
// Fires for a modelled blocking call (`fs.*Sync`, `child_process.*Sync`,
// `time.sleep`, `requests.*`, `subprocess.run`, …) that sits directly inside
// an async function (the innermost enclosing function is async), with the
// callee resolved through the file's imports. Transform keeps the finding only
// when a request (`http_route`) or message entry point's call walk reaches
// that function: CLI, main / start-up, job and other entry kinds, and
// file-level (import) reach, give no finding. Fixtures in
// tests/fixtures/antipatterns/blocking-call-in-async/ cover the four §3.4
// categories for the JS family and Python; expected.json lists the 1-based
// lines of each finding per file.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, CONCEPT_FIELDS } from '../../../../src/shared/antipatterns/catalogue.js';
import { matchBlob } from '../../../../src/shared/antipatterns/engine.js';
import { concepts } from '../../../../src/shared/antipatterns/concepts/index.js';
import { computeAntipatternFindings } from '../../../../src/worker/transform/antipatternFindings.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURES = path.join(root, 'tests/fixtures/antipatterns/blocking-call-in-async');
const HARNESS_RUN = path.join(root, 'docs/ScratchPad/xlap-013-harness-run.md');
const RULE_ID = 'async/blocking-call-in-async';
const CATEGORIES = ['positive', 'negative', 'ambiguous', 'regression'];
const FAMILY_EXT = { js: ['js', 'ts'], python: ['py'] };
const LANGUAGE_OF = { js: 'javascript', ts: 'typescript', tsx: 'tsx', py: 'python' };

let grammars;
let catalogue;
const trees = [];

beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  catalogue = loadAntipatternCatalogue();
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
  return matchBlob({ tree: parse(language, text), language, path: `src/sample.${language}`, text }).filter((r) => r.rule_id === RULE_ID);
}

const lines = (language, text) => findings(language, text).map((r) => r.start_line);

describe('the shipped rule', () => {
  it('is in the async catalogue as a performance rule over Call, needing a resolved callee', () => {
    const r = catalogue.byId.get(RULE_ID);
    expect(r).toBeDefined();
    expect(r).toMatchObject({ theme: 'async', category: 'performance', concept: 'Call', needs: 'resolved' });
    expect(r.message).toMatch(/event loop|worker/i);
    expect(r.fix.length).toBeGreaterThan(10);
    expect(catalogue.rulesFor('Call')).toContain(r);
  });

  it('is reached only from request and message entry points', () => {
    expect(catalogue.byId.get(RULE_ID).reachFrom).toEqual(['http_route', 'message']);
  });

  it('maturity stays audit for every language', () => {
    for (const l of catalogue.languages) expect(catalogue.maturityOf(RULE_ID, l)).toBe('audit');
  });

  it('Call records carry resolvedName and inAsyncFunction', () => {
    expect(CONCEPT_FIELDS.Call).toEqual(expect.arrayContaining(['resolvedName', 'inAsyncFunction']));
  });

  it('the JS and Python models list the blocking calls', () => {
    const js = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/antipatterns/models/js.json'), 'utf8'));
    const py = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/antipatterns/models/python.json'), 'utf8'));
    expect(js.blockingCalls).toEqual(expect.arrayContaining(['fs.*Sync', 'child_process.*Sync']));
    expect(py.blockingCalls).toEqual(expect.arrayContaining(['time.sleep', 'requests.get', 'requests.post', 'subprocess.run']));
  });
});

describe('AC1: fires for a modelled blocking call directly inside an async function', () => {
  it.each([
    ['javascript', "import fs from 'fs';\nasync function h() {\n  return fs.readFileSync('a');\n}\n", [3]],
    ['javascript', "import fs from 'node:fs';\nasync function h() {\n  fs.writeFileSync('a', 'b');\n}\n", [3]],
    ['javascript', "import * as fs from 'fs';\nconst h = async () => {\n  fs.existsSync('a');\n};\n", [3]],
    ['javascript', "const fs = require('fs');\nclass C {\n  async load() {\n    return fs.readdirSync('.');\n  }\n}\n", [4]],
    ['javascript', "const { readFileSync } = require('fs');\nasync function h() {\n  return readFileSync('a');\n}\n", [3]],
    ['javascript', "import { execSync } from 'child_process';\nasync function h() {\n  execSync('ls');\n}\n", [3]],
    ['javascript', "const cp = require('node:child_process');\nasync function h() {\n  cp.spawnSync('ls');\n}\n", [3]],
    ['typescript', "import fs from 'fs';\nexport async function h(p: string): Promise<string> {\n  return fs.readFileSync(p, 'utf8');\n}\n", [3]],
    ['tsx', "import fs from 'fs';\nexport async function h() {\n  fs.readFileSync('a');\n  return <div />;\n}\n", [3]],
    ['python', 'import time\nasync def h():\n    time.sleep(1)\n', [3]],
    ['python', 'from time import sleep\nasync def h():\n    sleep(1)\n', [3]],
    ['python', 'import requests\nasync def h(u):\n    return requests.get(u)\n', [3]],
    ['python', 'import requests as rq\nasync def h(u):\n    return rq.post(u, json={})\n', [3]],
    ['python', 'import subprocess\nasync def h():\n    subprocess.run(["ls"])\n', [3]],
    ['python', 'from subprocess import run\nclass C:\n    async def h(self):\n        run(["ls"])\n', [4]],
  ])('%s: fires', (language, text, expected) => {
    expect(lines(language, text)).toEqual(expected);
  });

  it.each([
    ['javascript', 'a sync function', "import fs from 'fs';\nfunction h() {\n  return fs.readFileSync('a');\n}\n"],
    ['javascript', 'a sync callback inside an async function', "import fs from 'fs';\nasync function h() {\n  return new Promise((r) => r(fs.readFileSync('a')));\n}\n"],
    ['javascript', 'top-level code', "import fs from 'fs';\nconst cfg = fs.readFileSync('a');\n"],
    ['javascript', 'the async API', "import fs from 'fs';\nasync function h() {\n  return fs.promises.readFile('a');\n}\n"],
    ['javascript', 'an unmodelled module', "import fs from 'fs-extra';\nasync function h() {\n  return fs.readJson('a');\n}\n"],
    ['javascript', 'an unresolved fs', "async function h(fs) {\n  return fs.readFileSync('a');\n}\n"],
    ['javascript', 'a local shadowing the import', "import fs from 'fs';\nasync function h() {\n  const fs = makeFs();\n  return fs.readFileSync('a');\n}\n"],
    ['python', 'a sync def', 'import time\ndef h():\n    time.sleep(1)\n'],
    ['python', 'asyncio.sleep', 'import asyncio\nasync def h():\n    await asyncio.sleep(1)\n'],
    ['python', 'a sync def nested in an async def', 'import time\nimport asyncio\nasync def h():\n    def work():\n        time.sleep(1)\n    await asyncio.to_thread(work)\n'],
    ['python', 'a lambda in an async def', 'import requests\nimport asyncio\nasync def h(u):\n    return await asyncio.to_thread(lambda: requests.get(u))\n'],
    ['python', 'an unresolved name', 'async def h():\n    time.sleep(1)\n'],
    ['python', 'a non-request requests call', 'import requests\nasync def h():\n    return requests.Session()\n'],
  ])('%s: silent for %s', (language, _what, text) => {
    expect(lines(language, text)).toEqual([]);
  });

  it('the adapters resolve the callee to module.member and say whether the innermost function is async', () => {
    const call = (language, text, calleeName) => concepts(parse(language, text), language, 'Call').find((r) => r.calleeName === calleeName);
    expect(call('javascript', "import fs from 'node:fs';\nasync function h() { fs.readFileSync('a'); }\n", 'readFileSync')).toMatchObject({ resolvedName: 'fs.readFileSync', inAsyncFunction: true });
    expect(call('javascript', "import { execSync as x } from 'child_process';\nfunction h() { x('a'); }\n", 'x')).toMatchObject({ resolvedName: 'child_process.execSync', inAsyncFunction: false });
    expect(call('javascript', "foo();\n", 'foo')).toMatchObject({ resolvedName: null, inAsyncFunction: false });
    expect(call('python', 'import time\nasync def h():\n    time.sleep(1)\n', 'sleep')).toMatchObject({ resolvedName: 'time.sleep', inAsyncFunction: true });
    expect(call('python', 'from os import path\ndef h():\n    path.join("a")\n', 'join')).toMatchObject({ resolvedName: 'os.path.join', inAsyncFunction: false });
  });

  it('the finding carries the callee as evidence and no source text', () => {
    const [row] = findings('python', 'import time\nasync def handler_secret():\n    time.sleep(5)\n');
    expect(row.evidence).toEqual([expect.objectContaining({ kind: 'Call', callee: 'time.sleep', module: 'time' })]);
    expect(row.symbol).toMatchObject({ name: 'handler_secret' });
    expect(JSON.stringify(row)).not.toContain('time.sleep(5)');
  });
});

describe('AC1 / AC2: Transform keeps it only when reached from a request or message entry point', () => {
  const SYMBOLS = [
    { id: 1, parentId: null, kind: 'function' }, // the entry point's handler
    { id: 2, parentId: null, kind: 'function' }, // the async function with the blocking call
  ];
  const EDGES = [{ fromSymbolId: 1, toSymbolId: 2, resolution: 'exact' }];
  const match = (over = {}) => ({
    id: 1, path: 'src/server/routes.js', language: 'javascript', ruleId: RULE_ID, startLine: 3, endLine: 3,
    symbolId: 2, qualifiedName: 'load', evidence: '[]', basis: 'resolved', anchor: 'a1', suppressedInline: 0, ...over,
  });
  const run = (kind, { symbolId = 1, matches = [match()], edges = EDGES } = {}) => computeAntipatternFindings({
    matches,
    rules: catalogue.byId,
    maturityOf: catalogue.maturityOf,
    entries: [{ entryId: 'e1', kind, path: 'src/server/routes.js', symbolId }],
    entryFiles: [{ entryId: 'e1', path: 'src/server/routes.js', level: 0, strong: 1 }],
    callEdges: edges,
    symbols: SYMBOLS,
  });

  it.each(['http_route', 'message'])('kept when a %s entry point reaches the function by call', (kind) => {
    const { findings: out } = run(kind);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ ruleId: RULE_ID, reach: 'call', entryPointsReached: 1, maturity: 'audit', confidence: 'high' });
  });

  it.each(['cli_command', 'main', 'job', 'event', 'ipc', 'public_api', 'user', 'test'])('silent when only a %s entry point reaches it', (kind) => {
    const { findings: out, stats } = run(kind);
    expect(out).toEqual([]);
    expect(stats.outOfReach).toBe(1);
  });

  it('silent when a request entry point does not reach the function', () => {
    expect(run('http_route', { edges: [] }).findings).toEqual([]);
  });

  it('silent on file-level (import) reach only: start-up code in a file that also declares an inline route', () => {
    expect(run('http_route', { symbolId: null }).findings).toEqual([]);
  });

  it('counts only the request and message entry points that reach it', () => {
    const { findings: out } = computeAntipatternFindings({
      matches: [match()],
      rules: catalogue.byId,
      entries: [
        { entryId: 'e1', kind: 'http_route', path: 'src/server/routes.js', symbolId: 1 },
        { entryId: 'e2', kind: 'cli_command', path: 'src/server/routes.js', symbolId: 1 },
      ],
      entryFiles: [
        { entryId: 'e1', path: 'src/server/routes.js', level: 0, strong: 1 },
        { entryId: 'e2', path: 'src/server/routes.js', level: 0, strong: 1 },
      ],
      callEdges: EDGES,
      symbols: SYMBOLS,
    });
    expect(out).toHaveLength(1);
    expect(out[0].entryPointsReached).toBe(1);
  });

  it('rules without reachFrom are unaffected', () => {
    const rules = new Map([['logic/toy', { id: 'logic/toy', theme: 'logic', category: 'correctness', severity: 'warning', concept: 'Assign' }]]);
    const { findings: out } = computeAntipatternFindings({ matches: [match({ ruleId: 'logic/toy' })], rules });
    expect(out).toHaveLength(1);
    expect(out[0].reach).toBe('none');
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

  it('the harness run is recorded, with counts only, and maturity stays audit', () => {
    const doc = fs.readFileSync(HARNESS_RUN, 'utf8');
    expect(doc).toContain(RULE_ID);
    expect(doc).toMatch(/label\.mjs/);
    expect(doc).toMatch(/audit/);
    const maturity = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/antipatterns/maturity.json'), 'utf8'));
    expect(maturity.entries.filter((e) => e.rule === RULE_ID)).toEqual([]);
  });
});
