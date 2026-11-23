import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import Database from 'better-sqlite3';
import { getEgressStats, getEgressDestinations, getEgressDestination, getEgressPackages, getEgressDeclared } from '../../../src/main/queries/egressQueries.js';
import { createEgressAllowlistStore } from '../../../src/main/settings/egressAllowlistStore.js';

let db, allowlist;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec(fs.readFileSync(new URL('../../../docs/Data Model/Schema.ddl', import.meta.url), 'utf8'));
  db.exec("INSERT INTO raw_snapshot VALUES ('c', NULL, 1, 0, NULL)");
  const data = {};
  allowlist = createEgressAllowlistStore({ store: { get: (k, d) => data[k] ?? d, set: (k, v) => { data[k] = v; } } });
});
afterEach(() => db.close());
function destination(key, { when = ['startup'], capabilities = ['telemetry'], local = 0, identity = 0, host = key } = {}) {
  db.prepare('INSERT INTO metric_egress_destination VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('c', key, host, 'Sentry', JSON.stringify(capabilities), 1, JSON.stringify(when), identity, local, 0, '@sentry/node', 'confirmed');
}
function site(key, env = null) {
  db.prepare('INSERT INTO metric_egress_site VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run('c', 'app.js', 20, null, 'telemetry', '@sentry/node', 'Sentry.init', key, env ? 'env' : 'literal', env, 'confirmed', 'startup', '["main"]', '["os.hostname"]');
}
describe('egress read queries', () => {
  it('removes all Sentry reasons immediately when its host becomes expected, without writing metrics', () => {
    destination('o123.ingest.sentry.io'); site('o123.ingest.sentry.io');
    const rows = () => getEgressDestinations(db, 'c', allowlist.get('repo'));
    expect(rows()[0]).toMatchObject({ flagged: true, reasons: ['start-up', 'telemetry'] });
    const before = db.prepare('SELECT * FROM metric_egress_destination').all();
    allowlist.add('repo', { kind: 'host', value: 'o123.ingest.sentry.io' });
    expect(rows()[0]).toMatchObject({ expected: true, flagged: false, reasons: [] });
    expect(getEgressStats(db, 'c', allowlist.get('repo')).phoneHomeFlags).toBe(0);
    expect(db.prepare('SELECT * FROM metric_egress_destination').all()).toEqual(before);
    allowlist.remove('repo', { kind: 'host', value: 'o123.ingest.sentry.io' });
    expect(rows()[0].flagged).toBe(true);
  });
  it('flags each independent signal but never local, expected, or ordinary user traffic', () => {
    destination('background', { when: ['background'], capabilities: ['http'] });
    destination('update', { when: ['user'], capabilities: ['update'] });
    destination('identity', { when: ['unknown'], capabilities: ['http'], identity: 1 });
    destination('user', { when: ['user'], capabilities: ['http'] });
    destination('localhost', { local: 1, identity: 1 });
    destination('from UPDATE_URL', { host: null }); site('from UPDATE_URL', 'UPDATE_URL');
    allowlist.add('repo', { kind: 'env', value: 'UPDATE_URL' });
    const rows = getEgressDestinations(db, 'c', allowlist.get('repo'));
    expect(rows.filter(r => r.flagged).map(r => r.destinationKey).sort()).toEqual(['background', 'identity', 'update']);
    expect(rows.find(r => r.destinationKey === 'identity').reasons).toContain('identity reads');
    expect(getEgressDestinations(db, 'c', [], { capability: 'update', flagged: true })).toHaveLength(1);
  });
  it('returns details, bounded snippet ranges, evidence, reaching entry points, and identity reads', () => {
    destination('sentry.io'); site('sentry.io');
    db.exec("INSERT INTO raw_blob VALUES ('app', 'javascript', 100, 25, 0, 0, 'parsed', NULL); INSERT INTO raw_tree_entry VALUES ('c', 'app.js', 'app'); INSERT INTO raw_egress_literal VALUES ('app', 20, 'url', 'https://sentry.io', 'sentry.io', 0)");
    db.exec("INSERT INTO metric_entry_point VALUES ('c', 'main', 'main', 'main', 'App', 'app.js', 1, NULL, 'raw_entry_point', 1)");
    const detail = getEgressDestination(db, 'c', 'sentry.io');
    expect(detail.sites[0]).toMatchObject({ path: 'app.js', line: 20, snippetRange: { startLine: 5, endLine: 25 }, evidence: { source: 'literal', destinationKey: 'sentry.io', literalCandidates: [{ path: 'app.js', line: 20, value: 'https://sentry.io' }] }, identityReads: ['os.hostname'] });
    expect(detail.entryPoints[0]).toMatchObject({ entryId: 'main', label: 'App' });
    expect(detail.identityReads).toEqual(['os.hostname']);
    expect(getEgressDestination(db, 'c', 'missing')).toBeNull();
    expect(getEgressDestinations(db, 'other')).toEqual([]);
  });
  it('lists network packages with direct/transitive and usage, plus unflagged declared entries', () => {
    db.exec("INSERT INTO raw_blob VALUES ('lock', 'json', 1, 1, 0, 0, 'parsed', NULL); INSERT INTO raw_tree_entry VALUES ('c', 'package-lock.json', 'lock'); INSERT INTO raw_lockfile VALUES ('lock', 'npm', 'package-lock'); INSERT INTO raw_lockfile_entry VALUES ('lock', '@sentry/node', '1', 1, 0), ('lock', 'axios', '1', 0, 0), ('lock', 'not-network', '1', 1, 0)");
    destination('sentry.io'); site('sentry.io');
    expect(getEgressPackages(db, 'c')).toEqual(expect.arrayContaining([
      expect.objectContaining({ package: '@sentry/node', isDirect: true, state: 'used' }),
      expect.objectContaining({ package: 'axios', isDirect: false, state: 'installed-but-unseen' }),
    ]));
    expect(getEgressPackages(db, 'c')).toHaveLength(2);
    db.exec(`INSERT INTO metric_egress_declared VALUES ('c', 'csp', 'https://example.com', 'index.html', 1, '{}')`);
    expect(getEgressDeclared(db, 'c')[0]).toMatchObject({ source: 'csp', detail: {}, flagged: false });
  });
  it('returns all stat strip fields and the latest audit when the later audit table exists', () => {
    destination('dynamic', { host: null }); site('dynamic');
    expect(getEgressStats(db, 'c')).toMatchObject({ destinations: 1, callSites: 1, phoneHomeFlags: 1, telemetrySdks: 1, dynamicCount: 1, lastAudit: null });
    db.exec("CREATE TABLE ai_egress_audit (commit_sha TEXT, created_at INTEGER, summary_md TEXT, provider TEXT, model TEXT); INSERT INTO ai_egress_audit VALUES ('c', 10, 'old', 'local', 'm'), ('c', 20, 'latest', 'local', 'm'), ('other', 30, 'wrong commit', 'local', 'm')");
    expect(getEgressStats(db, 'c').lastAudit).toMatchObject({ createdAt: 20, summaryMd: 'latest' });
  });
  it('serves the stat strip under 300ms for an in-memory snapshot with 3,000 files (NFR-067)', () => {
    db.transaction(() => {
      const blob = db.prepare("INSERT INTO raw_blob VALUES (?, 'javascript', 1, 1, 0, 0, 'parsed', NULL)");
      const tree = db.prepare("INSERT INTO raw_tree_entry VALUES ('c', ?, ?)");
      for (let i = 0; i < 3000; i++) { blob.run(`b${i}`); tree.run(`f${i}.js`, `b${i}`); destination(`host${i}.example`); site(`host${i}.example`); }
    })();
    const start = performance.now();
    const stats = getEgressStats(db, 'c');
    const elapsed = performance.now() - start;
    expect(stats.destinations).toBe(3000);
    expect(stats.callSites).toBe(3000);
    expect(elapsed).toBeLessThan(300);
    console.info(`NFR-067: 3,000-file stat strip ${elapsed.toFixed(1)}ms`);
  });
});
