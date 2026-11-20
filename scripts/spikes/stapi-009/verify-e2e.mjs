// STAPI-009 end-to-end check (epic 20 working increment) on a real repo that
// the real pipeline has analysed (see ../aidiag-001/analyse.mjs). It goes the
// way the app goes, below the Electron window:
//   diagrams:list   createDiagramHandlers().list() on the readonly insight.db
//   gallery         stateTestApiGroups(list): the groups with data
//   + Generate      stateTestApiGenerateOptions / ScopeOptions / GenerateRequest
//   entry points    testMapEntryScope (Code Quality) and moduleApiEntryScope
//                   (Architecture inspector)
//   diagrams:get    createDiagramHandlers().get(type, scope)
//   click-through   every node ref / edge, box and row source in the model
//                   must name a file that exists in the repo, and a line
//                   inside that file (what store.openFileAt opens)
//   export          Mermaid and PlantUML source through diagramSource, written
//                   by the real diagrams:export handler to --out
// Prints a JSON report and exits 1 when a check fails.
//
//   node scripts/spikes/stapi-009/verify-e2e.mjs <repoPath> --user-data <dir> [--out <dir>]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openInsightDb } from '../../../src/shared/db/insightDb.js';
import { createDiagramHandlers } from '../../../src/main/diagrams/diagramIpc.js';
import { createDiagramExportHandlers } from '../../../src/main/diagrams/diagramExportIpc.js';
import { diagramSource } from '../../../src/shared/diagrams/diagramSource.js';
import { exportFileName } from '../../../src/shared/diagrams/diagramExport.js';
import {
  stateTestApiGroups,
  stateTestApiGenerateOptions,
  stateTestApiScopeOptions,
  stateTestApiGenerateRequest,
  stateTestApiPathSuggestions,
  machineChoices,
  testMapEntryScope,
  moduleApiEntryScope,
} from '../../../src/renderer/lib/stateTestApiModel.js';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const repoPath = path.resolve(args[0] ?? '.');
const userDataPath = path.resolve(opt('--user-data') ?? '.');
const outDir = path.resolve(opt('--out') ?? fs.mkdtempSync(path.join(os.tmpdir(), 'stapi009-export-')));
fs.mkdirSync(outDir, { recursive: true });

const db = openInsightDb(repoPath, { userDataPath, readonly: true });
// The analysed commit is the repo's HEAD (analyse.mjs analyses HEAD).
const repo = { headSha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim() };
const handlers = createDiagramHandlers({ query: (fn) => fn(db, repo), headSha: () => repo.headSha });
const exporter = createDiagramExportHandlers({
  showSaveDialog: async (o) => ({ canceled: false, filePath: o.defaultPath }),
  writeFile: (p, d) => fs.promises.writeFile(p, d),
  writeClipboard: () => {},
  defaultDir: () => outDir,
});

const failures = [];
const fail = (msg) => failures.push(msg);
const lineCounts = new Map();
function lineCount(rel) {
  if (!lineCounts.has(rel)) {
    const abs = path.join(repoPath, rel);
    lineCounts.set(rel, fs.existsSync(abs) && fs.statSync(abs).isFile() ? fs.readFileSync(abs, 'utf8').split('\n').length : null);
  }
  return lineCounts.get(rel);
}

/** A module ref must be an analysed module (it opens that module's screen). */
const modules = new Set(db.prepare('SELECT DISTINCT module_path FROM metric_module WHERE commit_sha = ?').pluck().all(repo.headSha));
const moduleOk = (p) => modules.size === 0 || modules.has(p);

/** Every click target in a model: node refs, and source objects anywhere (edges, boxes, rows, members). */
function clickTargets(model) {
  const out = [];
  const seen = new Set();
  const walk = (v, where) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${where}[${i}]`));
    for (const [k, x] of Object.entries(v)) {
      if ((k === 'source' || k === 'ref') && x && typeof x === 'object' && typeof x.path === 'string' && x.path !== '') {
        // A module ref opens a screen (Architecture, or the test map repo view's per-module test map), not a file.
        if (k === 'ref' && x.kind === 'module') out.push({ where: `${where}.${k}`, module: x.path });
        else if (k === 'ref' && x.kind !== 'file' && x.kind !== 'function') continue;
        else out.push({ where: `${where}.${k}`, path: x.path, line: x.line ?? null });
      } else walk(x, `${where}.${k}`);
    }
  };
  walk(model, model.type);
  return out;
}

async function check(label, type, scope) {
  const model = handlers.get(type, scope);
  const r = { label, type, scope, available: model?.available !== false, title: model?.title ?? null };
  if (model?.available === false) {
    fail(`${label}: unavailable (${model.reason})`);
    return r;
  }
  r.nodes = model.nodes?.length ?? 0;
  r.edges = model.edges?.length ?? 0;
  r.boxes = model.boxes?.length ?? 0;
  r.inferred = model.inferred ?? null;
  const targets = clickTargets(model);
  const bad = targets.filter((t) => {
    if (t.module !== undefined) return !moduleOk(t.module);
    const n = lineCount(t.path);
    return n === null || (t.line !== null && (t.line < 1 || t.line > n));
  });
  r.clickTargets = targets.length;
  r.sampleTarget = targets[0] ?? null;
  r.badTargets = bad.slice(0, 5);
  if (targets.length === 0) fail(`${label}: no click-through targets`);
  if (bad.length) fail(`${label}: ${bad.length} click targets point at missing files or lines`);
  r.exports = {};
  for (const format of ['mermaid', 'plantuml']) {
    const src = diagramSource(model, format, {});
    if (!src.supported || !src.text) {
      fail(`${label}: ${format} not supported (${src.reason})`);
      continue;
    }
    const fileName = exportFileName({ repoName: path.basename(repoPath), title: model.title, type, commitSha: repo.headSha }, src.extension);
    const res = await exporter.exportFile({ format: src.extension, fileName, data: src.text });
    if (!res.ok) fail(`${label}: ${format} export failed (${res.error})`);
    r.exports[format] = { file: res.path, bytes: fs.statSync(res.path).size, firstLine: src.text.split('\n')[0] };
  }
  return r;
}

const list = handlers.list();
const groups = stateTestApiGroups(list, null);
const report = {
  repoPath,
  headSha: repo.headSha,
  gallery: groups.map((g) => ({ type: g.type, label: g.label, heading: g.heading, cards: g.cards.length })),
  generate: stateTestApiGenerateOptions(list).map((o) => ({ ...o, scopePicker: stateTestApiScopeOptions(o.type).map((s) => s.kind) })),
  diagrams: [],
};
for (const t of ['state_machine', 'test_map', 'route_surface', 'module_api']) {
  if (!groups.some((g) => g.type === t)) fail(`gallery: no ${t} group`);
}

// + Generate diagram, one per type, scopes as the dialog builds them.
const machines = machineChoices(list);
report.machines = { total: machines.length, inferred: machines.filter((m) => m.inferred).length };
// --test-module / --api-module pick the module scopes; else the first known one.
const pick = (name, known) => (opt(name) && known.includes(opt(name)) ? opt(name) : known[0]);
const apiModules = [pick('--api-module', stateTestApiPathSuggestions(list, 'module_api', 'module'))];
const testModules = [pick('--test-module', stateTestApiPathSuggestions(list, 'test_map', 'module'))];
const requests = [
  ...machines.map((machine) => [`Generate · state machine · ${machine.label}`, { type: 'state_machine', scopeKind: 'machine', machine }]),
  ['Generate · test map (repo)', { type: 'test_map', scopeKind: 'repo' }],
  ['Generate · test map (module)', { type: 'test_map', scopeKind: 'module', path: testModules[0] }],
  ['Generate · route surface', { type: 'route_surface', scopeKind: 'repo' }],
  ['Generate · module API', { type: 'module_api', scopeKind: 'module', path: apiModules[0] }],
];
for (const [label, choice] of requests) {
  const req = stateTestApiGenerateRequest(choice);
  if (!req.ok) {
    fail(`${label}: ${req.error}`);
    continue;
  }
  report.diagrams.push(await check(label, req.type, req.scope));
}
// Entry points: Code Quality "Test map" (scope = a module) and Architecture "Public API".
report.diagrams.push(await check('Code Quality · Test map link', 'test_map', testMapEntryScope({ kind: 'module', path: testModules[0] })));
report.diagrams.push(await check('Architecture · Public API link', 'module_api', moduleApiEntryScope(apiModules[0])));

report.exportDir = outDir;
report.failures = failures;
console.log(JSON.stringify(report, null, 2));
db.close();
process.exit(failures.length ? 1 : 0);
