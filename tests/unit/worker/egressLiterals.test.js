import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { extractEgressLiterals } from '../../../src/worker/egress/literals.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';
import { openInsightDb } from '../../../src/shared/db/insightDb.js';
const ddl = fs.readFileSync(new URL('../../../docs/Data Model/Schema.ddl', import.meta.url), 'utf8');
const scan = (text, file = 'app.js') => extractEgressLiterals({ text, paths: [file] });
const values = (rows, kind) => rows.filter(r => r.kind === kind).map(r => r.value);

describe('egress literal extraction', () => {
  it('extracts URLs, IPs and network-adjacent hosts with line and local flags', () => {
    const rows = scan('const url = "https://API.example.com/v1";\nnet.connect(443, "db.example.com");\nconst ip = "127.0.0.1";\nconst v6 = "::1";\nlog("not-a-host.example");\nnet.connect(\n  443,\n  "other.example.com"\n);');
    expect(rows).toContainEqual({ line: 1, kind: 'url', value: 'https://api.example.com/v1', host: 'api.example.com', is_local: 0 });
    expect(values(rows, 'host')).toEqual(['db.example.com', 'other.example.com']);
    expect(rows.filter(r => r.kind === 'ip').map(r => r.is_local)).toEqual([1, 1]);
  });
  it('records environment names in all supported forms without resolving values', () => {
    expect(values(scan(`process.env.API_URL; os.environ['PY_HOST']; os.environ.get('PY_URL'); os.Getenv("GO_ENDPOINT"); ENV['RUBY_DSN']`), 'env_name')).toEqual(['API_URL', 'PY_HOST', 'PY_URL', 'GO_ENDPOINT', 'RUBY_DSN']);
  });
  it.each(['config.json', 'config.yaml', '.env.production'])('records config names and literal URLs in %s', file => {
    const rows = scan('"API_URL": "https://api.example/x"\nDB_HOST=secret\nRPC_ENDPOINT: hidden\nDB_DSN=x\nAPI_BASE=y', file);
    expect(values(rows, 'config_key')).toEqual(['API_URL', 'DB_HOST', 'RPC_ENDPOINT', 'DB_DSN', 'API_BASE']);
    expect(values(rows, 'url')).toEqual(['https://api.example/x']);
    expect(JSON.stringify(rows)).not.toMatch(/secret|hidden/);
  });
  it('records CSP connect-src entries in HTML and code strings', () => {
    for (const text of [`<meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' https://api.example wss://ws.example; img-src *">`, `const policy = "connect-src https://api.example wss://ws.example;"`]) {
      expect(values(scan(text), 'csp')).toEqual(expect.arrayContaining(['https://api.example/', 'wss://ws.example/']));
    }
  });
  it('sanitises every destination and performs no fetch', () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => { throw new Error('network forbidden'); });
    try {
      const rows = scan(`fetch("https://user:password@api.example/x?token=secret#fragment");\nconst csp = "connect-src https://user:password@api.example/x?token=secret#fragment";`);
      expect(values(rows, 'url')).toContain('https://api.example/x');
      expect(values(rows, 'csp')).toContain('https://api.example/x');
      expect(JSON.stringify(rows)).not.toMatch(/password|user:|token=|fragment|secret/);
      expect(fetch).not.toHaveBeenCalled();
    } finally { fetch.mockRestore(); }
  });
  it('bumps the extractor version', () => expect(EXTRACT_VERSION).toBeGreaterThan(25));
  it('defines the blob-only schema and composite primary key', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      const columns = db.prepare('PRAGMA table_info(raw_egress_literal)').all();
      expect(columns.map(c => c.name)).toEqual(['blob_sha', 'line', 'kind', 'value', 'host', 'is_local']);
      expect(columns.filter(c => c.pk).map(c => c.name)).toEqual(['blob_sha', 'line', 'kind', 'value']);
      expect(db.prepare('PRAGMA foreign_key_list(raw_egress_literal)').all().map(r => r.table)).toEqual(['raw_blob']);
    } finally { db.close(); }
  });
  it('migrates a version 35 database using the canonical table definition', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'egress-migrate-'));
    let db;
    try {
      db = openInsightDb('/fixture', { userDataPath: dir });
      const sql = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'raw_egress_literal'").get()?.sql;
      expect(sql).toBeTruthy();
      db.exec("DROP TABLE raw_egress_literal; UPDATE schema_meta SET value = '35' WHERE key = 'schema_version'");
      db.close();
      db = openInsightDb('/fixture', { userDataPath: dir });
      expect(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'raw_egress_literal'").get().sql).toBe(sql);
    } finally { if (db?.open) db.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
  it('persists sanitised rows, reuses unchanged blobs, and replaces the current tree on change', () => {
    const db = new Database(':memory:');
    db.exec(ddl);
    const commit = 'c'.repeat(40);
    db.prepare('INSERT INTO raw_snapshot VALUES (?, NULL, 0, 0, NULL)').run(commit);
    let sha = 'a'.repeat(40);
    let text = 'fetch("https://user:password@api.example/x?token=secret#fragment")';
    const git = vi.fn(args => ({ stdout: args[0] === 'ls-tree'
      ? Buffer.from(`100644 blob ${sha} ${Buffer.byteLength(text)}\tapp.js\0`)
      : Buffer.from(`${sha} blob ${Buffer.byteLength(text)}\n${text}\n`) }));
    const extract = vi.fn(extractEgressLiterals);
    const run = () => runExtractFiles({ db, commitSha: commit, repoPath: '/fixture' }, { runGitSync: git, grammars: new Map(), securityCatalogues: [], extractEgressLiterals: extract });
    try {
      const first = run();
      expect(db.prepare('SELECT value FROM raw_egress_literal').all()).toEqual([{ value: 'https://api.example/x' }]);
      expect(run()).toBe(first);
      expect(extract).toHaveBeenCalledTimes(1);
      sha = 'b'.repeat(40); text = 'fetch("https://new.example/")'; run();
      expect(extract).toHaveBeenCalledTimes(2);
      expect(db.prepare('SELECT value FROM raw_egress_literal JOIN raw_tree_entry USING(blob_sha) WHERE commit_sha = ?').all(commit)).toEqual([{ value: 'https://new.example/' }]);
    } finally { db.close(); }
  });
});
