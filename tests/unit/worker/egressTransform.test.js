import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../src/worker/parse/extractSymbols.js';
import { extractEgressLiterals } from '../../../src/worker/egress/literals.js';
import { loadEgress, writeEgress, runsWhen } from '../../../src/worker/transform/egress.js';
import { applySnapshotRetention } from '../../../src/worker/snapshotRetention.js';
import { openInsightDb } from '../../../src/shared/db/insightDb.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';

const ddl = fs.readFileSync(new URL('../../../docs/Data Model/Schema.ddl', import.meta.url), 'utf8');
let db, grammars, serial;
beforeAll(async () => { grammars = await loadGrammars(); });
afterAll(() => grammars.dispose());
beforeEach(() => {
  db = new Database(':memory:'); db.pragma('foreign_keys = ON'); db.exec(ddl); serial = 0;
  db.exec("INSERT INTO raw_snapshot VALUES ('c', NULL, 1, 0, NULL)");
});
afterEach(() => db.close());
function source(text, language = 'javascript', path = 'app.js') {
  const blob = `b${++serial}`;
  const parsed = parseSource({ text, language, paths: [path], grammars });
  expect(parsed.status, parsed.error).toBe('parsed');
  db.prepare('INSERT INTO raw_blob VALUES (?, ?, ?, ?, 0, 0, ?, NULL)').run(blob, language, text.length, text.split('\n').length, 'parsed');
  db.prepare('INSERT INTO raw_blob_content VALUES (?, ?)').run(blob, text);
  db.prepare('INSERT INTO raw_tree_entry VALUES (?, ?, ?)').run('c', path, blob);
  const ids = [];
  for (const s of parsed.symbols) {
    const id = db.prepare('INSERT INTO raw_symbol (blob_sha, parent_id, kind, name, start_line, end_line, type_text) VALUES (?, ?, ?, ?, ?, ?, ?)').run(blob, ids[s.parentIndex] ?? null, s.kind, s.name, s.startLine, s.endLine, s.typeText ?? null).lastInsertRowid;
    ids.push(id);
    for (const call of s.calls ?? []) db.prepare('INSERT INTO raw_call (blob_sha, caller_symbol_id, callee_name, receiver_text, kind, line) VALUES (?, ?, ?, ?, ?, ?)').run(blob, id, call.calleeName, call.receiver, call.kind, call.line);
  }
  for (const i of parsed.imports) db.prepare('INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, ?, ?, ?)').run(blob, i.specifier, i.kind, JSON.stringify(i.importedNames), i.line);
  for (const r of extractEgressLiterals({ text, paths: [path] })) db.prepare('INSERT INTO raw_egress_literal VALUES (?, ?, ?, ?, ?, ?)').run(blob, r.line, r.kind, r.value, r.host, r.is_local);
  return { blob, ids, symbols: parsed.symbols };
}
const inventory = () => loadEgress(db, { commitSha: 'c' });
function edge(from, to, fromPath = 'app.js', toPath = 'app.js') {
  db.prepare("INSERT INTO metric_call_edge VALUES ('c', ?, ?, 1, 'exact', ?, ?, 1, NULL)").run(from, to, fromPath, toPath);
}
function entry(id, kind, symbol, path = 'app.js') {
  db.prepare("INSERT INTO metric_entry_point VALUES ('c', ?, ?, ?, ?, ?, 1, ?, 'raw_entry_point', 1)").run(id, kind, kind, id, path, symbol);
  db.prepare("INSERT INTO metric_flow_entry_file VALUES ('c', ?, ?, 'call', 1, 0)").run(id, path);
}

describe('egress transform', () => {
  it('migrates existing snapshots from schema 36 using canonical definitions', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-transform-'));
    let migrated;
    try {
      migrated = openInsightDb('/egress-fixture', { userDataPath: directory });
      migrated.exec("INSERT INTO raw_snapshot VALUES ('kept', NULL, 1, 0, NULL)");
      const tables = ['metric_egress_site', 'metric_egress_destination', 'metric_egress_declared'];
      const definitions = tables.map(t => migrated.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(t).sql);
      for (const table of tables) migrated.exec(`DROP TABLE ${table}`);
      migrated.exec("UPDATE schema_meta SET value = '36' WHERE key = 'schema_version'");
      migrated.close();
      migrated = openInsightDb('/egress-fixture', { userDataPath: directory });
      expect(tables.map(t => migrated.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(t).sql)).toEqual(definitions);
      expect(migrated.prepare('SELECT commit_sha FROM raw_snapshot').pluck().all()).toContain('kept');
    } finally {
      migrated?.close(); fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  it('runs after flow reach in the transform stage and honours excluded paths', () => {
    source("fetch('https://included.example')");
    source("fetch('https://excluded.example')", 'javascript', 'excluded.js');
    transformCommit({ db, commitSha: 'c', isExcluded: p => p === 'excluded.js' });
    expect(db.prepare('SELECT destination_key FROM metric_egress_site').pluck().all()).toEqual(['included.example']);
  });
  it('matches Electron member imports and keeps separate argument evidence on one line', () => {
    source(`import { shell } from 'electron';
function send() {
 shell.openExternal('https://browser.example');
 fetch('https://one.example'); fetch('https://two.example');
}`);
    expect(inventory().sites.map(s => s.destination_key)).toEqual(['browser.example', 'one.example', 'two.example']);
  });
  it('does not mistake locally shadowed imports or function parameters for network bindings', () => {
    source(`import https from 'https';
function local() {
 const https = cache;
 https.get('https://lookalike.example');
}
function another(https) { https.get('https://lookalike.example'); }`);
    expect(inventory().sites).toEqual([]);
  });
  it('counts distinct calls even with the same API, line and host', () => {
    source(`function send() { fetch('https://same.example/a'); fetch('https://same.example/b'); }`);
    expect(inventory().sites).toHaveLength(2);
    writeEgress(db, { commitSha: 'c' });
    expect(db.prepare('SELECT site_count FROM metric_egress_destination').pluck().get()).toBe(2);
    expect(db.prepare('SELECT COUNT(*) FROM metric_egress_site').pluck().get()).toBe(2);
  });
  it('resolves constants by reference and lexical scope, not strings or adjacent assignments', () => {
    source(`const BASE = 'https://module.example'; const OTHER = 'https://other.example';
function send() {
 const BASE = 'https://local.example';
 fetch(BASE);
 fetch(OTHER);
 fetch('BASE');
}`);
    expect(inventory().sites.map(s => s.destination_key)).toEqual(['local.example', 'other.example', 'dynamic']);
  });
  it('includes navigator reads and only UUIDs with evidence of persistence', () => {
    source(`import { v4 } from 'uuid';
import fs from 'node:fs';
function persisted() {
 const id = v4();
 fs.writeFileSync('id.txt', id);
 const agent = navigator.userAgent;
 fetch('https://identity.example');
}
function ephemeral() {
 const id = v4();
 fetch('https://other.example');
}`);
    expect(inventory().sites.map(s => s.identity_reads)).toEqual([['navigator.userAgent', 'v4'], []]);
  });
  it('keeps shadowing and typed receivers in their own lexical scopes', () => {
    source(`import https from 'node:https';
function local() { const https = cache; https.get('https://ignored.example'); }
https.get('https://real.example');`);
    source(`using System.Net.Http;
class App {
 void First(HttpClient client) { client.GetAsync("https://typed.example"); }
 void Second(Cache client) { client.GetAsync("https://ignored.example"); }
}`, 'c_sharp', 'app.cs');
    expect(inventory().destinations.map(d => d.host).sort()).toEqual(['real.example', 'typed.example']);
  });
  it('does not classify a deferred module callback as startup and uses its entry kind', () => {
    source(`setTimeout(() => {
 fetch('https://timer.example');
}, 100);
button.addEventListener('click', () => {
 fetch('https://click.example');
});
fetch('https://startup.example');`);
    entry('timer', 'timer', null); entry('button', 'ui', null);
    db.exec("UPDATE metric_entry_point SET line = 4 WHERE entry_id = 'button'");
    expect(inventory().sites.map(s => [s.runs_when, s.entry_ids])).toEqual([
      ['background', ['timer']], ['user', ['button']], ['startup', []],
    ]);
  });
  it('uses literal, referenced constants, config, env, then dynamic without unrelated URL contamination', () => {
    source(`const BASE = 'https://constant.example/path';
function send() {
 const other = 'https://unrelated.example';
 fetch('https://user:secret@literal.example/x?token=secret#secret');
 fetch(BASE);
 fetch(config.API_ENDPOINT);
 fetch(process.env.UPDATE_URL);
 fetch(unknown);
 fetch(
   'https://multiline.example/x'
 );
}`);
    const sites = inventory().sites;
    expect(sites.map(s => [s.destination_key, s.destination_source, s.confidence])).toEqual([
      ['literal.example', 'literal', 'confirmed'], ['constant.example', 'constant', 'likely'],
      ['from API_ENDPOINT', 'config', 'likely'], ['from UPDATE_URL', 'env', 'likely'],
      ['dynamic', 'dynamic', 'possible'], ['multiline.example', 'literal', 'confirmed'],
    ]);
    expect(sites[3].env_name).toBe('UPDATE_URL');
    expect(JSON.stringify(inventory())).not.toMatch(/secret|token=/);
  });
  it('finds package calls individually and suppresses installed-unseen when the package is used', () => {
    const { blob, ids } = source(`import Sentry from '@sentry/node';
function send() {
 Sentry.init('https://sentry.example');
 Sentry.captureMessage('hi');
}`);
    db.prepare("INSERT INTO metric_call_external VALUES ('c', ?, '@sentry/node', 2, 'app.js', 3)").run(ids[0]);
    db.prepare("INSERT INTO raw_lockfile VALUES (?, 'npm', 'package-lock')").run(blob);
    for (const pkg of ['@sentry/node', 'posthog-node']) db.prepare('INSERT INTO raw_lockfile_entry VALUES (?, ?, ?, 1, 0)').run(blob, pkg, '1');
    const result = inventory();
    expect(result.sites).toHaveLength(2);
    expect(result.sites.every(s => s.package === '@sentry/node')).toBe(true);
    expect(result.destinations.filter(d => d.installed_unseen)).toMatchObject([{ package: 'posthog-node', confidence: 'possible', site_count: 0 }]);
  });
  it.each([
    ['main', 'startup'], ['electron_main', 'startup'], ['module_top_level', 'startup'],
    ['timer', 'background'], ['job', 'background'], ['scheduled_job', 'background'], ['worker', 'background'],
    ['ui', 'user'], ['ipc', 'user'], ['cli_command', 'user'], ['http_route', 'user'], ['event', 'user'], ['public_api', 'unknown'],
  ])('maps entry kind %s to %s explicitly', (kind, expected) => expect(runsWhen(kind)).toBe(expected));
  it('uses symbol reach, lists reaching entries, aggregates timing and recognises module startup', () => {
    const { ids } = source(`fetch('http://localhost:11434');
function start() { send(); }
function click() { send(); }
function send() { fetch('https://shared.example/a'); }
function unused() { fetch('https://unused.example'); }`);
    entry('boot', 'main', ids[0]); entry('click', 'ipc', ids[1]);
    edge(ids[0], ids[2]); edge(ids[1], ids[2]);
    const result = inventory();
    expect(result.sites.find(s => s.symbol_id === null)).toMatchObject({ runs_when: 'startup' });
    expect(result.sites.find(s => s.symbol_id === ids[2]).entry_ids).toEqual(['boot', 'click']);
    expect(result.sites.find(s => s.symbol_id === ids[3]).runs_when).toBe('unknown');
    expect(result.destinations.find(d => d.host === 'shared.example').runs_when).toEqual(['startup', 'user']);
    expect(result.destinations.find(d => d.host === 'localhost').is_local).toBe(1);
  });
  it('collects identity reads in the same function and callers through exactly two hops', () => {
    const { ids } = source(`import os from 'node:os';
function distant() { os.homedir(); grand(); }
function grand() { os.userInfo(); parent(); }
function parent() { os.hostname(); send(); }
function send() { os.networkInterfaces(); fetch('https://identity.example'); }`);
    edge(ids[0], ids[1]); edge(ids[1], ids[2]); edge(ids[2], ids[3]);
    expect(inventory().sites[0].identity_reads).toEqual(['os.hostname', 'os.networkInterfaces', 'os.userInfo']);
    expect(inventory().destinations[0].has_identity_reads).toBe(1);
  });
  it('groups hosts across paths and capabilities, keeping site counts and service labels', () => {
    source(`function a() { fetch('https://same.example/a'); new WebSocket('wss://same.example/b'); }`);
    const d = inventory().destinations[0];
    expect(d).toMatchObject({ host: 'same.example', site_count: 2, capabilities: ['http', 'websocket'], is_local: 0 });
  });
  it('records infra images and ingress hosts, CSP and endpoint env names only as declarations', () => {
    const { blob } = source(`const csp = "connect-src https://csp.example";
const endpoint = process.env.API_URL;
const ignored = process.env.USER;`);
    db.prepare("INSERT INTO raw_infra_node (blob_sha, ordinal, format, document, kind, name, image, line, detail) VALUES (?, 0, 'compose', 0, 'service', 'db', 'postgres:16', 1, '{}')").run(blob);
    const id = db.prepare("INSERT INTO raw_infra_node (blob_sha, ordinal, format, document, kind, name, line, detail) VALUES (?, 1, 'kubernetes', 0, 'ingress', 'api', 2, '{}')").run(blob).lastInsertRowid;
    db.prepare("INSERT INTO raw_infra_link (node_id, kind, target, line, detail) VALUES (?, 'backend', 'api', 2, ?)").run(id, JSON.stringify({ host: 'ingress.example' }));
    expect(inventory().declared.map(d => d.name).sort()).toEqual(['API_URL', 'csp.example', 'ingress.example', 'postgres:16']);
    expect(inventory().sites).toEqual([]);
    expect(inventory().destinations).toEqual([]);
  });
  it('persists canonical tables, replaces a commit idempotently, cascades retention, and stores no flags', () => {
    source(`fetch('https://example.com'); const endpoint = process.env.API_URL;`);
    writeEgress(db, { commitSha: 'c' }); writeEgress(db, { commitSha: 'c' });
    expect(db.prepare('SELECT COUNT(*) n FROM metric_egress_site').get().n).toBe(1);
    expect(JSON.parse(db.prepare('SELECT capabilities FROM metric_egress_destination').get().capabilities)).toEqual(['http']);
    for (const table of ['metric_egress_site', 'metric_egress_destination', 'metric_egress_declared']) {
      expect(db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name).join(' ')).not.toMatch(/flag|phone/);
      expect(db.prepare(`PRAGMA foreign_key_list(${table})`).all()).toEqual(expect.arrayContaining([expect.objectContaining({ table: 'raw_snapshot', on_delete: 'CASCADE' })]));
    }
    db.exec("INSERT INTO raw_snapshot VALUES ('new', NULL, 2, 0, NULL)");
    applySnapshotRetention(db, { commitSha: 'new', keepCount: 1, isCommitOnRef: () => false });
    for (const table of ['metric_egress_site', 'metric_egress_destination', 'metric_egress_declared']) expect(db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n).toBe(0);
  });
  it.each([
    ['javascript', 'javascript.js'], ['typescript', 'typescript.ts'], ['python', 'python.py'],
    ['go', 'go.go'], ['java', 'java.java'], ['c_sharp', 'csharp.cs'], ['rust', 'rust.rs'],
  ])('finds all planted %s sites with no lookalikes', (language, file) => {
    const text = fs.readFileSync(new URL(`../../fixtures/egress/${file}`, import.meta.url), 'utf8');
    source(text, language, file);
    const planted = text.split('\n').flatMap((line, i) => line.includes('EGRESS') ? [i + 1] : []);
    expect(inventory().sites.map(s => s.line)).toEqual(planted);
  });
  it('finds at least 90% of the known destinations in the Insight-derived fixture', () => {
    const expected = JSON.parse(fs.readFileSync(new URL('../../fixtures/egress/insight-expected.json', import.meta.url), 'utf8'));
    source(fs.readFileSync(new URL('../../fixtures/egress/insight.js', import.meta.url), 'utf8'));
    const found = new Set(inventory().destinations.map(d => d.host));
    expect(expected.destinations.filter(d => found.has(d.host)).length / expected.destinations.length).toBeGreaterThanOrEqual(0.9);
  });
});
