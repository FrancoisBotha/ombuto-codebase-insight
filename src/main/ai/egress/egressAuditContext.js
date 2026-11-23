// The phone-home audit's computed context (EGRS-008, epic 35 §3 "Input"):
// facts from static analysis at the analysed commit, never model output.
//
// - the static inventory: every destination with its service, capabilities,
//   when it runs, confidence, phone-home flag reasons (the repo's allowlist
//   applied, as the screen shows them) and its call sites as path:line;
// - the start-up and background paths: each start-up or background site with
//   the entry points that reach it;
// - the installed telemetry SDKs: network packages with the telemetry
//   capability or that send on initialisation, used or installed-but-unseen.
//
// For the LLM provider (which cannot read files) `excerpts` adds the code
// around the sites of dynamic, environment variable and flagged destinations
// (±6 lines) and the config lines that name the environment variables (±2),
// from raw_blob_content. A CLI agent reads the files itself.
//
// Both parts are capped so the prompt stays a rough, predictable size.
import { getEgressDestinations, getEgressPackages } from '../../queries/egressQueries.js';

export const MAX_CONTEXT_CHARS = 48_000;
export const MAX_EXCERPT_CHARS = 32_000;
const MAX_SITES_PER_DESTINATION = 12;
const SITE_CONTEXT = 6;
const CONFIG_CONTEXT = 2;
const MAX_EXCERPTS = 40;

const loc = (p, l) => `${p}:${l}`;
const parseJson = (v) => {
  try {
    const x = JSON.parse(v);
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
};

function capped(lines, max, what) {
  const out = [];
  let size = 0;
  for (let i = 0; i < lines.length; i++) {
    if (size + lines[i].length + 1 > max) {
      out.push(`(${lines.length - i} more ${what} lines left out to keep the context small)`);
      break;
    }
    out.push(lines[i]);
    size += lines[i].length + 1;
  }
  return out.join('\n');
}

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{allowlist?: object[], excerpts?: boolean}} [options]
 * @returns {{text: string, excerpts: string, destinations: number, sites: number, telemetry: number}}
 */
export function buildEgressAuditContext(db, commitSha, { allowlist = [], excerpts = false } = {}) {
  const destinations = getEgressDestinations(db, commitSha, allowlist);
  const siteRows = db
    .prepare('SELECT path, line, capability, package, api, destination_key, destination_source, env_name, runs_when, entry_ids, identity_reads FROM metric_egress_site WHERE commit_sha = ? ORDER BY path, line')
    .all(commitSha);
  const byDest = new Map();
  for (const s of siteRows) {
    if (!byDest.has(s.destination_key)) byDest.set(s.destination_key, []);
    byDest.get(s.destination_key).push(s);
  }

  const lines = [`Static inventory: ${destinations.length} destinations, ${siteRows.length} call sites.`];
  for (const d of destinations) {
    const facts = [
      d.serviceLabel,
      d.capabilities.join(', ') || null,
      `runs: ${d.runsWhen.join(', ') || 'unknown'}`,
      d.confidence ? `confidence ${d.confidence}` : null,
      d.isLocal ? 'local' : null,
      d.installedUnseen ? `installed, no call site (${d.package})` : null,
      d.expected ? 'expected by the user' : null,
      d.flagged ? `FLAGGED: ${d.reasons.join(', ')}` : null,
    ].filter(Boolean);
    lines.push(`- ${d.destinationKey}${d.host && d.host !== d.destinationKey ? ` (host ${d.host})` : ''}: ${facts.join('; ')}`);
    const sites = byDest.get(d.destinationKey) ?? [];
    for (const s of sites.slice(0, MAX_SITES_PER_DESTINATION)) {
      const how = s.destination_source === 'env' && s.env_name ? `from env ${s.env_name}` : s.destination_source;
      const ids = parseJson(s.identity_reads);
      lines.push(`  - ${loc(s.path, s.line)} ${s.api}${s.package ? ` [${s.package}]` : ''} (${how}, ${s.runs_when})${ids.length ? `, identity reads: ${ids.join(', ')}` : ''}`);
    }
    if (sites.length > MAX_SITES_PER_DESTINATION) lines.push(`  - (${sites.length - MAX_SITES_PER_DESTINATION} more sites)`);
  }

  const entries = new Map(db.prepare('SELECT entry_id, kind, label, path, line FROM metric_entry_point WHERE commit_sha = ?').all(commitSha).map((e) => [e.entry_id, e]));
  const early = siteRows.filter((s) => s.runs_when === 'startup' || s.runs_when === 'background');
  lines.push('', `Start-up and background paths (${early.length} sites):`);
  if (early.length === 0) lines.push('- none found');
  for (const s of early) {
    const from = parseJson(s.entry_ids)
      .map((id) => entries.get(id))
      .filter(Boolean)
      .map((e) => `${e.label} (${e.kind}, ${loc(e.path, e.line)})`);
    lines.push(`- ${s.runs_when}: ${loc(s.path, s.line)} ${s.api} → ${s.destination_key}${from.length ? `; reached from ${from.join(', ')}` : ''}`);
  }

  const telemetry = getEgressPackages(db, commitSha).filter((p) => p.capabilities.includes('telemetry') || p.initPhonesHome);
  lines.push('', `Installed telemetry SDKs and packages that send on initialisation (${telemetry.length}):`);
  if (telemetry.length === 0) lines.push('- none found');
  for (const p of telemetry) {
    lines.push(`- ${p.package}@${p.version} (${p.serviceLabel ?? 'unknown service'}; ${p.isDirect ? 'direct' : 'transitive'}; ${p.state}${p.initPhonesHome ? '; sends on initialisation' : ''})`);
  }

  return {
    text: capped(lines, MAX_CONTEXT_CHARS, 'inventory'),
    excerpts: excerpts ? buildExcerpts(db, commitSha, destinations, byDest) : '',
    destinations: destinations.length,
    sites: siteRows.length,
    telemetry: telemetry.length,
  };
}

/** Code around the sites that need resolving or judging, and the config lines naming their env vars. */
function buildExcerpts(db, commitSha, destinations, byDest) {
  const content = db.prepare(
    'SELECT c.content FROM raw_tree_entry t JOIN raw_blob_content c ON c.blob_sha = t.blob_sha WHERE t.commit_sha = ? AND t.path = ?',
  );
  const files = new Map();
  const linesOf = (p) => {
    if (!files.has(p)) {
      const row = content.get(commitSha, p);
      files.set(p, typeof row?.content === 'string' ? row.content.split(/\r?\n/) : null);
    }
    return files.get(p);
  };
  const wanted = [];
  const envNames = new Set();
  for (const d of destinations) {
    const needs = d.destinationKey === 'dynamic' || d.destinationKey.startsWith('from ') || d.flagged;
    if (!needs) continue;
    for (const s of byDest.get(d.destinationKey) ?? []) {
      wanted.push({ path: s.path, line: s.line, around: SITE_CONTEXT });
      if (s.env_name) envNames.add(s.env_name);
    }
  }
  if (envNames.size > 0) {
    const names = [...envNames];
    const rows = db
      .prepare(
        `SELECT t.path, l.line FROM raw_tree_entry t JOIN raw_egress_literal l ON l.blob_sha = t.blob_sha
          WHERE t.commit_sha = ? AND l.kind IN ('config_key', 'env_name') AND l.value IN (${names.map(() => '?').join(', ')})
          ORDER BY t.path, l.line`,
      )
      .all(commitSha, ...names);
    for (const r of rows) wanted.push({ path: r.path, line: r.line, around: CONFIG_CONTEXT });
    // Config files (JSON, YAML, .env.example...) that are text but not parsed for keys: a plain search.
    const configs = db
      .prepare(
        `SELECT t.path, c.content FROM raw_tree_entry t JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
          WHERE t.commit_sha = ? AND (t.path LIKE '%.json' OR t.path LIKE '%.yml' OR t.path LIKE '%.yaml' OR t.path LIKE '%.toml'
            OR t.path LIKE '%.env%' OR t.path LIKE '%.ini' OR t.path LIKE '%.properties') LIMIT 500`,
      )
      .all(commitSha);
    for (const f of configs) {
      const text = String(f.content ?? '');
      if (!names.some((n) => text.includes(n))) continue;
      text.split(/\r?\n/).forEach((l, i) => {
        if (names.some((n) => l.includes(n))) wanted.push({ path: f.path, line: i + 1, around: CONFIG_CONTEXT });
      });
    }
  }

  const seen = new Set();
  const blocks = [];
  for (const w of wanted) {
    if (blocks.length >= MAX_EXCERPTS) break;
    const key = `${w.path}:${w.line}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const lines = linesOf(w.path);
    if (!lines) continue;
    const from = Math.max(1, w.line - w.around);
    const to = Math.min(lines.length, w.line + w.around);
    const body = [];
    for (let n = from; n <= to; n++) body.push(`${String(n).padStart(4)}| ${lines[n - 1]}`);
    blocks.push(`--- ${w.path} lines ${from}-${to}\n${body.join('\n')}`);
  }
  return capped(blocks.join('\n').split('\n'), MAX_EXCERPT_CHARS, 'excerpt');
}
