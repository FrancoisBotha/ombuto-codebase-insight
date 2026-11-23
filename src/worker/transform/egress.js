import { matchCall, matchIdentity, matchPackage } from '../../shared/egress/matcher.js';
import { sanitiseUrl } from '../../shared/egress/sanitiseUrl.js';
import { extractEgressLiterals } from '../egress/literals.js';
import { sourceEvidence } from './egressSource.js';
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';

// The persisted site has a single timing. If several kinds reach it, startup
// wins, then background, then user. Destinations retain the complete set.
export const ENTRY_TIMING = Object.freeze({
  main: 'startup', electron_main: 'startup', module_top_level: 'startup',
  timer: 'background', job: 'background', scheduled_job: 'background', worker: 'background', message: 'background',
  ui: 'user', ipc: 'user', cli: 'user', cli_command: 'user', http_handler: 'user', http_route: 'user', event: 'user', user: 'user',
});
export const runsWhen = kind => ENTRY_TIMING[kind] ?? 'unknown';
const sorted = values => [...new Set(values)].sort();
const timingOrder = ['startup', 'background', 'user', 'unknown'];
const json = value => { try { return JSON.parse(value ?? '{}'); } catch { return {}; } };
const endpoint = /(?:^|_)(?:URL|HOST|ENDPOINT|DSN|BASE)$/i;
const apiName = call => [call.receiver_text, call.callee_name].filter(Boolean).join('.');
const symbolKey = (path, id) => `${path}:${id ?? 'module'}`;

function destination(call, evidence, literals) {
  // Prefer the actual argument span so adjacent calls on one line keep their
  // own destinations. raw rows remain the fallback when source is unavailable.
  const argumentLiterals = extractEgressLiterals({ text: `fetch(${call.args ?? ''})` });
  const direct = argumentLiterals.find(r => ['url', 'host', 'ip'].includes(r.kind)) ??
    (call.offset == null ? literals.find(r => ['url', 'host', 'ip'].includes(r.kind) && r.line >= call.line && r.line <= call.endLine) : null);
  const refs = evidence.referenced(call);
  const constant = refs.flatMap(a => extractEgressLiterals({ text: `fetch(${a.text})` }))
    .find(r => ['url', 'host', 'ip'].includes(r.kind));
  const values = [call.args, ...refs.map(a => a.text)].join('\n');
  const local = extractEgressLiterals({ text: values });
  const config = values.match(/\b(?:config|settings|configuration)\s*(?:\.\s*([\w]+)|\[\s*['"]([\w]+)['"]\s*\])/i);
  const configRow = literals.find(r => r.kind === 'config_key' && new RegExp(`\\b${r.value}\\b`).test(values));
  const env = local.find(r => r.kind === 'env_name');
  const r = direct ?? constant;
  if (r) return { destination_key: r.host ?? r.value, destination_source: direct ? 'literal' : 'constant', env_name: null, confidence: direct ? 'confirmed' : 'likely', host: r.host ?? r.value, is_local: r.is_local };
  const configName = config?.[1] ?? config?.[2] ?? configRow?.value;
  if (configName) return { destination_key: `from ${configName}`, destination_source: 'config', env_name: null, confidence: 'likely', host: null, is_local: 0 };
  if (env) return { destination_key: `from ${env.value}`, destination_source: 'env', env_name: env.value, confidence: 'likely', host: null, is_local: 0 };
  return { destination_key: 'dynamic', destination_source: 'dynamic', env_name: null, confidence: 'possible', host: null, is_local: 0 };
}

/** Read-only, deterministic inventory of one snapshot. JSON columns are arrays
 * here; writeEgress serialises them at the database boundary. */
export function loadEgress(db, { commitSha, isExcludedPath = () => false }) {
  const files = db.prepare(`SELECT t.path, t.blob_sha, b.language, c.content FROM raw_tree_entry t
    JOIN raw_blob b USING(blob_sha) LEFT JOIN raw_blob_content c USING(blob_sha)
    WHERE t.commit_sha = ? AND b.is_generated = 0 AND b.is_binary = 0 ORDER BY t.path`).all(commitSha)
    .filter(f => !isGeneratedPath(f.path) && !isExcludedPath(f.path));
  const raw = Object.fromEntries(['raw_symbol', 'raw_call', 'raw_import', 'raw_egress_literal', 'raw_infra_node', 'raw_lockfile_entry'].map(table => [table, db.prepare(`SELECT * FROM ${table} WHERE blob_sha = ?`)]));
  const edges = db.prepare('SELECT * FROM metric_call_edge WHERE commit_sha = ?').all(commitSha);
  const entries = db.prepare('SELECT * FROM metric_entry_point WHERE commit_sha = ? ORDER BY entry_id').all(commitSha);
  const flow = db.prepare('SELECT * FROM metric_flow_entry_file WHERE commit_sha = ? AND strong = 1').all(commitSha);
  const externals = db.prepare('SELECT * FROM metric_call_external WHERE commit_sha = ?').all(commitSha);
  const parents = new Map(), children = new Map();
  for (const e of edges.filter(e => ['exact', 'import', 'typed_receiver'].includes(e.resolution))) {
    const a = symbolKey(e.from_path, e.from_symbol_id), b = symbolKey(e.to_path, e.to_symbol_id);
    if (!parents.has(b)) parents.set(b, []); parents.get(b).push(a);
    if (!children.has(a)) children.set(a, []); children.get(a).push(b);
  }
  const reach = new Map();
  for (const e of entries) {
    const seen = new Set(), queue = e.symbol_id == null ? [] : [symbolKey(e.path, e.symbol_id)];
    for (let i = 0; i < queue.length; i++) {
      const key = queue[i]; if (seen.has(key)) continue;
      seen.add(key); queue.push(...(children.get(key) ?? []));
    }
    reach.set(e.entry_id, seen);
  }
  const identities = new Map(), candidates = [], declared = [], installed = new Set();
  for (const file of files) {
    const symbols = raw.raw_symbol.all(file.blob_sha);
    const calls = raw.raw_call.all(file.blob_sha);
    const literals = raw.raw_egress_literal.all(file.blob_sha).sort((a, b) => a.line - b.line || a.value.localeCompare(b.value));
    const evidence = sourceEvidence(file, symbols, raw.raw_import.all(file.blob_sha), calls);
    for (const call of [...evidence.calls, ...evidence.reads]) {
      if (!matchIdentity(call, evidence.context(call)).length) continue;
      const key = symbolKey(file.path, call.caller_symbol_id);
      if (!identities.has(key)) identities.set(key, []);
      identities.get(key).push(apiName(call));
    }
    for (const call of evidence.calls) {
      const context = evidence.context(call);
      const api = matchCall(call, context)[0];
      const external = externals.find(e => e.from_path === file.path && e.from_symbol_id === call.caller_symbol_id &&
        (e.package === context.binding?.package || e.line === call.line));
      const pkg = context.shadowed ? null : matchPackage(external?.package ?? context.binding?.package)[0];
      if (!api && !pkg) continue;
      const dest = destination(call, evidence, literals);
      const key = symbolKey(file.path, call.caller_symbol_id);
      const reaching = entries.filter(e => call.callbackLine != null
        ? e.path === file.path && e.line === call.callbackLine
        : reach.get(e.entry_id).has(key) ||
          (e.symbol_id == null && flow.some(f => f.entry_id === e.entry_id && f.path === file.path && f.level === 'import')));
      const timings = sorted([...(call.caller_symbol_id == null && call.callbackLine == null ? ['startup'] : []), ...reaching.map(e => runsWhen(e.kind))]);
      if (!timings.length) timings.push('unknown');
      candidates.push({ site: {
        commit_sha: commitSha, path: file.path, line: call.line, symbol_id: call.caller_symbol_id ?? null,
        capability: (api ?? pkg).capability, package: pkg ? (external?.package ?? context.binding?.package) : null,
        api: apiName(call), destination_key: dest.destination_key, destination_source: dest.destination_source,
        env_name: dest.env_name, confidence: dest.confidence,
        runs_when: timingOrder.find(t => timings.includes(t)), entry_ids: reaching.map(e => e.entry_id), identity_reads: [],
      }, dest, timings, service: pkg?.service ?? null, key });
    }
    for (const row of raw.raw_lockfile_entry.all(file.blob_sha)) installed.add(row.package);
    for (const r of literals) {
      if (r.kind !== 'csp' && !(r.kind === 'env_name' && endpoint.test(r.value))) continue;
      declared.push({ commit_sha: commitSha, source: r.kind, name: r.kind === 'csp' ? r.host ?? r.value : r.value, path: file.path, line: r.line, detail: { value: r.value, is_local: r.is_local } });
    }
    for (const n of raw.raw_infra_node.all(file.blob_sha)) {
      const image = n.image?.split('/').pop()?.split(/[:@]/)[0];
      const service = { postgres: 'PostgreSQL', postgresql: 'PostgreSQL', mysql: 'MySQL', mariadb: 'MariaDB', redis: 'Redis', mongo: 'MongoDB', rabbitmq: 'RabbitMQ', kafka: 'Kafka', elasticsearch: 'Elasticsearch', nats: 'NATS', memcached: 'Memcached' }[image];
      if (service) declared.push({ commit_sha: commitSha, source: 'infra', name: n.image, path: file.path, line: n.line, detail: { service_label: service } });
      if (n.kind === 'ingress') {
        const links = db.prepare('SELECT detail FROM raw_infra_link WHERE node_id = ?').all(n.id);
        for (const host of sorted([...links.map(l => json(l.detail).host), ...(json(n.detail).hosts ?? [])].filter(Boolean))) {
          const safe = sanitiseUrl(`https://${host}`);
          if (safe) declared.push({ commit_sha: commitSha, source: 'infra', name: safe.host, path: file.path, line: n.line, detail: { kind: 'ingress', is_local: Number(safe.local) } });
        }
      }
    }
  }
  const destinations = new Map(), sites = [];
  for (const { site, dest, timings, service, key } of candidates) {
    const scope = new Set([key]);
    let frontier = [key];
    for (let hop = 0; hop < 2; hop++) { frontier = frontier.flatMap(k => parents.get(k) ?? []).filter(k => !scope.has(k)); for (const k of frontier) scope.add(k); }
    site.identity_reads = sorted([...scope].flatMap(k => identities.get(k) ?? []));
    sites.push(site);
    if (!destinations.has(site.destination_key)) destinations.set(site.destination_key, {
      commit_sha: commitSha, destination_key: site.destination_key, host: dest.host, service_label: service,
      capabilities: [], site_count: 0, runs_when: [], has_identity_reads: 0, is_local: dest.is_local,
      installed_unseen: 0, package: site.package, confidence: site.confidence,
    });
    const d = destinations.get(site.destination_key);
    d.service_label ??= service; d.package ??= site.package;
    d.capabilities = sorted([...d.capabilities, site.capability]); d.site_count++;
    d.runs_when = sorted([...d.runs_when, ...timings]); d.has_identity_reads ||= Number(site.identity_reads.length > 0);
    if (['possible', 'likely', 'confirmed'].indexOf(site.confidence) > ['possible', 'likely', 'confirmed'].indexOf(d.confidence)) d.confidence = site.confidence;
  }
  for (const name of [...installed].sort()) {
    const pkg = matchPackage(name).find(p => p.initPhonesHome);
    if (!pkg || sites.some(s => s.package === name)) continue;
    const key = `installed:${name}`;
    destinations.set(key, { commit_sha: commitSha, destination_key: key, host: null, service_label: pkg.service, capabilities: [pkg.capability], site_count: 0, runs_when: ['unknown'], has_identity_reads: 0, is_local: 0, installed_unseen: 1, package: name, confidence: 'possible' });
  }
  sites.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.api.localeCompare(b.api));
  return { sites, destinations: [...destinations.values()], declared: [...new Map(declared.map(d => [JSON.stringify([d.source, d.name, d.path, d.line]), d])).values()] };
}

export function writeEgress(db, options) {
  const result = loadEgress(db, options);
  db.transaction(() => {
    for (const [suffix, rows] of [['site', result.sites], ['destination', result.destinations], ['declared', result.declared]]) {
      const table = `metric_egress_${suffix}`;
      db.prepare(`DELETE FROM ${table} WHERE commit_sha = ?`).run(options.commitSha);
      if (!rows.length) continue;
      const columns = Object.keys(rows[0]);
      const insert = db.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`);
      for (const row of rows) insert.run(...columns.map(c => typeof row[c] === 'object' && row[c] !== null ? JSON.stringify(row[c]) : row[c]));
    }
  })();
  return result.sites.length + result.destinations.length + result.declared.length;
}
