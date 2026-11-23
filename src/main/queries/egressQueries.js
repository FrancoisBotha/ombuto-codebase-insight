// Read-only, commit-scoped inventory. Flags are deliberately never persisted.
import { isExpectedDestination } from '../settings/egressAllowlistStore.js';
import { matchPackage } from '../../shared/egress/matcher.js';

const json = (value, fallback) => { try { return JSON.parse(value) ?? fallback; } catch { return fallback; } };
const array = value => { const parsed = json(value, []); return Array.isArray(parsed) ? parsed : []; };

/** Inventory sorted flagged first, ordinary next, expected last. Filters are optional. */
export function getEgressDestinations(db, commitSha, allowlist = [], filters = {}) {
  const envs = new Map();
  for (const r of db.prepare('SELECT DISTINCT destination_key, env_name FROM metric_egress_site WHERE commit_sha = ? AND env_name IS NOT NULL').all(commitSha)) {
    if (!envs.has(r.destination_key)) envs.set(r.destination_key, []);
    envs.get(r.destination_key).push(r.env_name);
  }
  return db.prepare('SELECT * FROM metric_egress_destination WHERE commit_sha = ?').all(commitSha).map(r => {
    const capabilities = array(r.capabilities), runsWhen = array(r.runs_when);
    const envNames = envs.get(r.destination_key) ?? [];
    const expected = isExpectedDestination({ host: r.host, envNames }, allowlist);
    const reasons = [];
    if (!expected && !r.is_local) {
      if (runsWhen.includes('startup')) reasons.push('start-up');
      if (runsWhen.includes('background')) reasons.push('background');
      for (const capability of ['telemetry', 'update']) if (capabilities.includes(capability)) reasons.push(capability);
      if (r.has_identity_reads) reasons.push('identity reads');
    }
    return { destinationKey: r.destination_key, host: r.host, serviceLabel: r.service_label,
      capabilities, siteCount: r.site_count, runsWhen, hasIdentityReads: !!r.has_identity_reads,
      isLocal: !!r.is_local, installedUnseen: !!r.installed_unseen, package: r.package,
      confidence: r.confidence, envNames, expected, flagged: reasons.length > 0, reasons };
  }).filter(r => (!filters?.capability || r.capabilities.includes(filters.capability)) &&
    (!filters?.runsWhen || r.runsWhen.includes(filters.runsWhen)) &&
    (typeof filters?.flagged !== 'boolean' || r.flagged === filters.flagged))
    .sort((a, b) => Number(a.expected) - Number(b.expected) || Number(b.flagged) - Number(a.flagged) || a.destinationKey.localeCompare(b.destinationKey));
}

/** Snippet ranges are for the existing Files reader; no working-tree reads occur here. */
export function getEgressDestination(db, commitSha, destinationKey, allowlist = []) {
  const destination = getEgressDestinations(db, commitSha, allowlist).find(r => r.destinationKey === destinationKey);
  if (!destination) return null;
  // The transform records the resolution kind, not an exact literal row ID.
  // Return matching static literals as candidates, never claim the call line
  // is the declaration line of a constant or environment variable.
  const literals = db.prepare(`SELECT t.path, l.line, l.kind, l.value, l.host
    FROM raw_tree_entry t JOIN raw_egress_literal l ON l.blob_sha = t.blob_sha
    WHERE t.commit_sha = ? AND (l.host = ? OR l.value = ? OR l.value = ?)
    ORDER BY t.path, l.line`).all(commitSha, destination.host, destinationKey,
      destinationKey.startsWith('from ') ? destinationKey.slice(5) : destinationKey);
  const sites = db.prepare(`SELECT s.*, b.line_count FROM metric_egress_site s
    LEFT JOIN raw_tree_entry t ON t.commit_sha = s.commit_sha AND t.path = s.path
    LEFT JOIN raw_blob b ON b.blob_sha = t.blob_sha
    WHERE s.commit_sha = ? AND s.destination_key = ? ORDER BY s.path, s.line`).all(commitSha, destinationKey).map(r => ({
    path: r.path, line: r.line, symbolId: r.symbol_id, capability: r.capability, package: r.package, api: r.api,
    confidence: r.confidence, runsWhen: r.runs_when, entryIds: array(r.entry_ids), identityReads: array(r.identity_reads),
    snippetRange: { startLine: Math.max(1, r.line - 15), endLine: Math.min(r.line_count ?? r.line + 15, r.line + 15) },
    evidence: { source: r.destination_source, destinationKey: r.destination_key, envName: r.env_name,
      callPath: r.path, callLine: r.line,
      literalCandidates: literals.filter(l => l.path === r.path && (r.destination_source !== 'literal' || l.line === r.line)) },
  }));
  const ids = new Set(sites.flatMap(s => s.entryIds));
  const entryPoints = db.prepare('SELECT * FROM metric_entry_point WHERE commit_sha = ? ORDER BY path, line, entry_id').all(commitSha)
    .filter(r => ids.has(r.entry_id)).map(r => ({ entryId: r.entry_id, kind: r.kind, label: r.label, path: r.path, line: r.line, symbolId: r.symbol_id }));
  return { ...destination, sites, entryPoints, identityReads: [...new Set(sites.flatMap(s => s.identityReads))] };
}

/** Network-capable lockfile packages; versions fold across lockfiles, direct in any wins. */
export function getEgressPackages(db, commitSha) {
  const used = new Map(db.prepare('SELECT package, COUNT(*) AS sites FROM metric_egress_site WHERE commit_sha = ? AND package IS NOT NULL GROUP BY package').all(commitSha).map(r => [r.package, r.sites]));
  return db.prepare(`SELECT l.ecosystem, e.package, e.version, MAX(e.is_direct) AS is_direct
    FROM raw_tree_entry t JOIN raw_lockfile l ON l.blob_sha = t.blob_sha
    JOIN raw_lockfile_entry e ON e.blob_sha = l.blob_sha WHERE t.commit_sha = ?
    GROUP BY l.ecosystem, e.package, e.version ORDER BY e.package, e.version`).all(commitSha).flatMap(r => {
    const matches = matchPackage(r.package);
    if (!matches.length) return [];
    return [{ ecosystem: r.ecosystem, package: r.package, version: r.version, isDirect: !!r.is_direct,
      state: used.has(r.package) ? 'used' : 'installed-but-unseen', siteCount: used.get(r.package) ?? 0,
      serviceLabel: matches[0].service, capabilities: [...new Set(matches.map(m => m.capability))],
      initPhonesHome: matches.some(m => m.initPhonesHome) }];
  });
}

export function getEgressDeclared(db, commitSha) {
  return db.prepare('SELECT * FROM metric_egress_declared WHERE commit_sha = ? ORDER BY source, name, path, line').all(commitSha)
    .map(r => ({ source: r.source, name: r.name, path: r.path, line: r.line, detail: json(r.detail, {}), flagged: false, reasons: [] }));
}

export function getEgressStats(db, commitSha, allowlist = []) {
  const destinations = getEgressDestinations(db, commitSha, allowlist);
  // The audit ticket owns this table. Until it lands, there has been no audit.
  let lastAudit = null;
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ai_egress_audit'").get()) {
    const row = db.prepare('SELECT created_at, summary_md, provider, model FROM ai_egress_audit WHERE commit_sha = ? ORDER BY created_at DESC LIMIT 1').get(commitSha);
    if (row) lastAudit = { createdAt: row.created_at, summaryMd: row.summary_md, provider: row.provider, model: row.model };
  }
  const telemetry = new Set(getEgressPackages(db, commitSha).filter(r => r.capabilities.includes('telemetry')).map(r => r.package));
  for (const r of db.prepare("SELECT DISTINCT package FROM metric_egress_site WHERE commit_sha = ? AND capability = 'telemetry' AND package IS NOT NULL").all(commitSha)) telemetry.add(r.package);
  for (const r of destinations) if (r.package && r.capabilities.includes('telemetry')) telemetry.add(r.package);
  return { destinations: destinations.length,
    callSites: db.prepare('SELECT COUNT(*) AS n FROM metric_egress_site WHERE commit_sha = ?').get(commitSha).n,
    phoneHomeFlags: destinations.filter(r => r.flagged).length, telemetrySdks: telemetry.size,
    dynamicCount: destinations.filter(r => r.destinationKey === 'dynamic').length, lastAudit };
}
