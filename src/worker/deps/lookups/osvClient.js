// OSV.dev batch advisory client (DEPHL-004, epic 8 FR-050, NFR-013, NFR-014).
//
// 1. POST https://api.osv.dev/v1/querybatch with up to OSV_BATCH_SIZE queries
//    of `{ package: { ecosystem, name }, version }` and nothing else (NFR-013;
//    no paths, file contents or repo identifiers). OSV answers with the ids of
//    the advisories that affect each exact version. When OSV pages a long
//    answer it returns an opaque `next_page_token`, which is sent back with
//    that one query (the token is OSV's own data, not ours).
// 2. GET https://api.osv.dev/v1/vulns/{id} for each advisory id not already
//    known, to read its summary, severity and affected ranges. The URL holds
//    only an id OSV itself returned.
//
// Severity is normalised to low | moderate | high | critical: from a CVSS v3
// vector (base score computed here) or a numeric score when there is one,
// else from the database's own rating (GHSA "MODERATE", "MEDIUM", ...).
//
// Never throws for network trouble. Packages whose lookup failed (network
// error, timeout, non-2xx, bad JSON) come back in `failed` and the reasons in
// `errors`; the stage leaves them not_checked. After a network error or a
// timeout the remaining requests are not attempted (the machine is most
// likely offline), so an offline run fails fast instead of waiting on every
// batch.
import { createHttpClient } from './httpClient.js';

export const OSV_API = 'https://api.osv.dev';
export const OSV_QUERYBATCH_URL = `${OSV_API}/v1/querybatch`;
export const OSV_VULN_URL = `${OSV_API}/v1/vulns/`;
/** OSV accepts up to 1000 queries per querybatch request. */
export const OSV_BATCH_SIZE = 1000;
/** Follow-up pages per batch before giving up on the rest of a long answer. */
const MAX_PAGES = 10;
const MAX_SUMMARY = 300;

/**
 * raw_lockfile.ecosystem → OSV ecosystem name. An ecosystem not listed is
 * never sent (CCPP-009: vcpkg, which OSV has no ecosystem for); its packages
 * come back in `failed` and stay not_checked.
 */
export const OSV_ECOSYSTEMS = Object.freeze({
  npm: 'npm',
  pypi: 'PyPI',
  maven: 'Maven',
  nuget: 'NuGet',
  go: 'Go',
  crates: 'crates.io',
  rubygems: 'RubyGems',
  conan: 'ConanCenter', // CCPP-009
});

// ---------------------------------------------------------------------------
// Severity
// ---------------------------------------------------------------------------

const CVSS3 = {
  AV: { N: 0.85, A: 0.62, L: 0.55, P: 0.2 },
  AC: { L: 0.77, H: 0.44 },
  PR_U: { N: 0.85, L: 0.62, H: 0.27 },
  PR_C: { N: 0.85, L: 0.68, H: 0.5 },
  UI: { N: 0.85, R: 0.62 },
  CIA: { H: 0.56, L: 0.22, N: 0 },
};

/** CVSS v3.1 "Roundup": smallest one-decimal number >= x, float-safe. */
function roundUp1(x) {
  const i = Math.round(x * 100_000);
  return i % 10_000 === 0 ? i / 100_000 : (Math.floor(i / 10_000) + 1) / 10;
}

/**
 * CVSS v3.0/v3.1 base score from a vector string, or null when it is not one.
 * @param {string} vector e.g. "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H"
 */
export function cvss3BaseScore(vector) {
  if (typeof vector !== 'string' || !/^CVSS:3\.[01]\//.test(vector)) return null;
  const m = {};
  for (const part of vector.split('/').slice(1)) {
    const [k, v] = part.split(':');
    m[k] = v;
  }
  const changed = m.S === 'C';
  const av = CVSS3.AV[m.AV];
  const ac = CVSS3.AC[m.AC];
  const pr = (changed ? CVSS3.PR_C : CVSS3.PR_U)[m.PR];
  const ui = CVSS3.UI[m.UI];
  const [c, i, a] = [CVSS3.CIA[m.C], CVSS3.CIA[m.I], CVSS3.CIA[m.A]];
  if ([av, ac, pr, ui, c, i, a].some((w) => w === undefined) || (m.S !== 'U' && m.S !== 'C')) return null;

  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  if (impact <= 0) return 0;
  const exploitability = 8.22 * av * ac * pr * ui;
  return roundUp1(Math.min(changed ? 1.08 * (impact + exploitability) : impact + exploitability, 10));
}

function bucketForScore(score) {
  if (!Number.isFinite(score) || score <= 0) return null;
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  if (score >= 4) return 'moderate';
  return 'low';
}

const TEXT_SEVERITY = {
  low: 'low',
  moderate: 'moderate',
  medium: 'moderate',
  high: 'high',
  important: 'high',
  critical: 'critical',
};

/**
 * @param {object} vuln an OSV advisory
 * @returns {{severity: 'low'|'moderate'|'high'|'critical'|null, cvssScore: number|null}}
 */
export function normaliseSeverity(vuln) {
  let best = null;
  for (const s of Array.isArray(vuln?.severity) ? vuln.severity : []) {
    const raw = typeof s?.score === 'string' ? s.score.trim() : s?.score;
    let score = null;
    if (typeof raw === 'string' && raw.startsWith('CVSS:3')) score = cvss3BaseScore(raw);
    else if (typeof raw === 'number' || (typeof raw === 'string' && /^\d+(\.\d+)?$/.test(raw))) score = Number(raw);
    if (Number.isFinite(score) && score >= 0 && score <= 10 && (best === null || score > best)) best = score;
  }
  const fromScore = bucketForScore(best);
  if (fromScore) return { severity: fromScore, cvssScore: best };

  const texts = [vuln?.database_specific?.severity];
  for (const a of Array.isArray(vuln?.affected) ? vuln.affected : []) {
    texts.push(a?.database_specific?.severity, a?.ecosystem_specific?.severity);
  }
  for (const t of texts) {
    const sev = typeof t === 'string' ? TEXT_SEVERITY[t.trim().toLowerCase()] : undefined;
    if (sev) return { severity: sev, cvssScore: null };
  }
  return { severity: null, cvssScore: null };
}

// ---------------------------------------------------------------------------
// Lookups
// ---------------------------------------------------------------------------

const keyOf = (p) => `${p.ecosystem}\u0000${p.package}\u0000${p.version}`;
const pick = (p) => ({ ecosystem: p.ecosystem, package: p.package, version: p.version });
const stopsEverything = (err) => err?.kind === 'network' || err?.kind === 'timeout';
const reason = (err) => (err instanceof Error ? err.message : String(err));

function toQuery(p) {
  // NFR-013: ecosystem, package name and version only.
  return { package: { ecosystem: OSV_ECOSYSTEMS[p.ecosystem], name: p.package }, version: p.version };
}

function idsOf(result) {
  const vulns = Array.isArray(result?.vulns) ? result.vulns : [];
  return vulns.map((v) => v?.id).filter((id) => typeof id === 'string' && id !== '');
}

async function queryBatch(http, batch) {
  const queries = batch.map(toQuery);
  const ids = batch.map(() => []);
  let pending = queries.map((q, idx) => ({ q, idx }));
  for (let page = 0; pending.length > 0 && page <= MAX_PAGES; page++) {
    const body = await http.postJson(OSV_QUERYBATCH_URL, { queries: pending.map((p) => p.q) });
    const results = body?.results;
    if (!Array.isArray(results) || results.length !== pending.length) {
      const err = new Error('unexpected querybatch response');
      err.kind = 'parse';
      throw err;
    }
    const next = [];
    results.forEach((r, n) => {
      const { idx } = pending[n];
      for (const id of idsOf(r)) if (!ids[idx].includes(id)) ids[idx].push(id);
      if (typeof r?.next_page_token === 'string' && r.next_page_token !== '') {
        next.push({ q: { ...queries[idx], page_token: r.next_page_token }, idx });
      }
    });
    pending = next;
  }
  return ids;
}

function sameName(a, b, ecosystem) {
  // PyPI names compare case-insensitively with -, _ and . equivalent (PEP 503).
  if (ecosystem === 'PyPI') return String(a).toLowerCase().replace(/[-_.]+/g, '-') === String(b).toLowerCase().replace(/[-_.]+/g, '-');
  return a === b;
}

function affectedFor(vuln, p) {
  const eco = OSV_ECOSYSTEMS[p.ecosystem];
  const all = Array.isArray(vuln?.affected) ? vuln.affected : [];
  const mine = all.filter((a) => a?.package?.ecosystem === eco && sameName(a?.package?.name, p.package, eco));
  return (mine.length ? mine : all).map((a) => {
    const out = { package: a.package };
    if (a.ranges !== undefined) out.ranges = a.ranges;
    if (a.versions !== undefined) out.versions = a.versions;
    return out;
  });
}

function summaryOf(vuln) {
  const text = typeof vuln?.summary === 'string' && vuln.summary.trim() ? vuln.summary : typeof vuln?.details === 'string' ? vuln.details : '';
  const line = text.trim().split(/\r?\n/)[0] ?? '';
  if (!line) return null;
  return line.length > MAX_SUMMARY ? `${line.slice(0, MAX_SUMMARY - 1)}…` : line;
}

function toSeconds(iso) {
  const ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Looks up advisories for package versions on OSV.dev.
 *
 * @param {Array<{ecosystem: string, package: string, version: string}>} packages  extra fields are ignored and never sent
 * @param {object} options
 * @param {ReturnType<typeof createHttpClient>} options.http
 * @param {Iterable<string>} [options.knownAdvisoryIds]  ids whose details are already stored and fresh
 * @param {number} [options.batchSize=OSV_BATCH_SIZE]
 * @returns {Promise<{
 *   results: Array<{ecosystem: string, package: string, version: string, advisoryIds: string[]}>,
 *   advisories: Array<{id: string, ecosystem: string, package: string, summary: string|null,
 *                      severity: string|null, cvssScore: number|null, affected: object[], publishedAt: number|null}>,
 *   failed: Array<{ecosystem: string, package: string, version: string}>,
 *   errors: string[]}>}
 */
export async function lookupAdvisories(packages, { http, knownAdvisoryIds = [], batchSize = OSV_BATCH_SIZE }) {
  const known = new Set(knownAdvisoryIds);
  const failed = [];
  const errors = [];
  const addError = (what, err) => {
    const msg = `OSV.dev ${what} failed: ${reason(err)}`;
    if (!errors.includes(msg)) errors.push(msg);
  };

  // De-duplicate and drop anything OSV cannot be asked about.
  const seen = new Set();
  const supported = [];
  for (const raw of packages ?? []) {
    const p = pick(raw);
    if (seen.has(keyOf(p))) continue;
    seen.add(keyOf(p));
    const ok = OSV_ECOSYSTEMS[p.ecosystem] && typeof p.package === 'string' && p.package !== '' && typeof p.version === 'string' && p.version !== '';
    if (ok) supported.push(p);
    else failed.push(p);
  }

  let stopped = false;
  const answered = []; // { p, ids }
  const size = Math.max(1, Math.floor(batchSize));
  for (let start = 0; start < supported.length; start += size) {
    const batch = supported.slice(start, start + size);
    if (stopped) {
      failed.push(...batch);
      continue;
    }
    try {
      const ids = await queryBatch(http, batch);
      batch.forEach((p, i) => answered.push({ p, ids: ids[i] }));
    } catch (err) {
      addError('query', err);
      failed.push(...batch);
      if (stopsEverything(err)) stopped = true;
    }
  }

  // Details for every advisory id not already known.
  const wanted = [];
  for (const { ids } of answered) for (const id of ids) if (!known.has(id) && !wanted.includes(id)) wanted.push(id);
  const details = new Map();
  const failedIds = new Set();
  for (const id of wanted) {
    if (stopped) {
      failedIds.add(id);
      continue;
    }
    try {
      details.set(id, await http.getJson(`${OSV_VULN_URL}${encodeURIComponent(id)}`));
    } catch (err) {
      addError('advisory details', err);
      failedIds.add(id);
      if (stopsEverything(err)) stopped = true;
    }
  }

  const results = [];
  for (const { p, ids } of answered) {
    if (ids.some((id) => failedIds.has(id))) failed.push(p);
    else results.push({ ...p, advisoryIds: ids });
  }

  const advisories = [];
  for (const [id, vuln] of details) {
    const owner = answered.find((a) => a.ids.includes(id)).p;
    const { severity, cvssScore } = normaliseSeverity(vuln);
    advisories.push({
      id,
      ecosystem: owner.ecosystem,
      package: owner.package,
      summary: summaryOf(vuln),
      severity,
      cvssScore,
      affected: affectedFor(vuln, owner),
      publishedAt: toSeconds(vuln?.published),
    });
  }

  return { results, advisories, failed, errors };
}

/**
 * Worker-thread entry for the sync bridge (./syncBridge.js): runs the lookup
 * against the real OSV.dev with the shared HTTP helper's defaults.
 *
 * @param {{packages: Array<{ecosystem: string, package: string, version: string}>, knownAdvisoryIds?: string[]}} args
 */
export async function lookupAdvisoriesOnline({ packages, knownAdvisoryIds = [] }) {
  return lookupAdvisories(packages, { http: createHttpClient(), knownAdvisoryIds });
}
