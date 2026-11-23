// Phone-home audit claim verification (EGRS-008, epic 35 §3 "Verification",
// FR-198). Every claim the model returns cites path:line and is checked against
// the analysed commit's code (raw_blob_content) and the static inventory
// (metric_egress_site, raw_egress_literal, raw_call):
//
// - rejected: the citation is invalid: no path:line, no such file at the
//   analysed commit, or a line outside the file;
// - verified: the cited line exists, and either it is an inventory site (of
//   the claimed destination, for a judge claim) or it contains the claimed
//   literal, host or API. A resolve claim proposes a host for a dynamic or
//   "from X" destination, so for it only the host (or literal) at the line
//   counts: the call site alone does not show where the host comes from;
// - unverified (AI-found): the line exists but there is no matching static
//   evidence. Such claims are listed apart and never shown as fact.
//
// auditResolutions: the verified resolve claims for dynamic and environment
// variable destinations, the only claims that change a destination.

/** The verdicts, strongest first. */
export const AUDIT_VERDICTS = Object.freeze(['verified', 'unverified', 'rejected']);

/** The claim types the prompt asks for. */
export const AUDIT_CLAIM_TYPES = Object.freeze(['resolve', 'missed', 'judge']);

const MAX_CLAIMS = 200;
const MAX_TEXT = 2000;
const str = (v, n = MAX_TEXT) => (typeof v === 'string' ? v.trim().slice(0, n) : '');

function tryJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The reply's JSON: the whole text, a fenced block, or the outermost {...}.
 *
 * @param {string} text
 * @returns {{ok: true, json: {summary: string, claims: any[]}} | {ok: false, error: string}}
 */
export function parseAuditOutput(text) {
  const raw = String(text ?? '').trim();
  const candidates = [raw];
  const fence = /```(?:json)?\s*\n([\s\S]*?)\n?```/i.exec(raw);
  if (fence) candidates.push(fence[1].trim());
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));
  for (const c of candidates) {
    const json = tryJson(c);
    if (json && typeof json === 'object' && !Array.isArray(json)) {
      if (!Array.isArray(json.claims)) return { ok: false, error: 'The reply JSON has no "claims" array.' };
      return { ok: true, json: { ...json, summary: typeof json.summary === 'string' ? json.summary : '' } };
    }
  }
  return { ok: false, error: 'The reply is not JSON.' };
}

/** "path:line" → { path, line }, or null. */
export function parseCite(cite) {
  const m = /^\s*(.+?):(\d+)(?:[-–]\d+)?\s*$/.exec(String(cite ?? ''));
  if (!m) return null;
  const path = m[1].trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const line = Number(m[2]);
  if (path === '' || /\s/.test(path) || !Number.isInteger(line)) return null;
  return { path, line };
}

const lower = (s) => String(s ?? '').toLowerCase();
const isResolvable = (key) => key === 'dynamic' || String(key ?? '').startsWith('from ');

/** The claim fields kept, cleaned. */
function normalise(raw) {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const type = AUDIT_CLAIM_TYPES.includes(c.type) ? c.type : 'judge';
  const out = {
    type,
    cite: str(c.cite, 500),
    destination: str(c.destination, 500) || null,
    host: str(c.host, 300).toLowerCase() || null,
    literal: str(c.literal, 500) || null,
    api: str(c.api, 200) || null,
    statement: str(c.statement),
  };
  if (type === 'judge' && typeof c.phonesHome === 'boolean') out.phonesHome = c.phonesHome;
  return out;
}

/**
 * Verifies each claim against the analysed commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {any[]} claims  the reply's claims
 * @returns {Array<object>}  each claim with path, line, verdict and reason
 */
export function verifyClaims(db, commitSha, claims) {
  const list = Array.isArray(claims) ? claims.slice(0, MAX_CLAIMS) : [];
  const fileStmt = db.prepare(
    `SELECT t.blob_sha, b.line_count, c.content FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       LEFT JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
      WHERE t.commit_sha = ? AND t.path = ?`,
  );
  const sitesStmt = db.prepare('SELECT destination_key, api FROM metric_egress_site WHERE commit_sha = ? AND path = ? AND line = ?');
  const literalsStmt = db.prepare('SELECT value, host FROM raw_egress_literal WHERE blob_sha = ? AND line = ?');
  const callsStmt = db.prepare('SELECT callee_name, receiver_text FROM raw_call WHERE blob_sha = ? AND line = ?');
  const files = new Map();
  const fileOf = (p) => {
    if (!files.has(p)) {
      const row = fileStmt.get(commitSha, p) ?? null;
      files.set(p, row ? { ...row, lines: typeof row.content === 'string' ? row.content.split(/\r?\n/) : null } : null);
    }
    return files.get(p);
  };

  return list.map((raw) => {
    const claim = normalise(raw);
    const done = (verdict, reason, extra = {}) => ({ ...claim, ...extra, verdict, reason });
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return done('rejected', 'The claim is not an object.', { path: null, line: null });
    const at = parseCite(claim.cite);
    if (!at) return done('rejected', 'The claim has no path:line citation.', { path: null, line: null });
    const where = { path: at.path, line: at.line };
    const file = fileOf(at.path);
    if (!file) return done('rejected', `${at.path} is not in the analysed commit.`, where);
    const lineCount = file.lines ? file.lines.length : Number(file.line_count) || 0;
    if (at.line < 1 || at.line > lineCount) return done('rejected', `${at.path} has no line ${at.line}.`, where);

    const text = file.lines ? file.lines[at.line - 1] ?? '' : '';
    const literals = literalsStmt.all(file.blob_sha, at.line);
    const sites = sitesStmt.all(commitSha, at.path, at.line);
    const holds = (needle) => {
      const n = lower(needle);
      if (!n) return false;
      return lower(text).includes(n) || literals.some((l) => lower(l.value).includes(n) || lower(l.host) === n);
    };
    const callsApi = (api) => {
      if (!api) return false;
      if (holds(api)) return true;
      const parts = api.split(/[.:#]+/).filter(Boolean);
      const callee = parts.pop();
      const receiver = parts.join('.');
      return callsStmt.all(file.blob_sha, at.line).some((c) => c.callee_name === callee && (!receiver || lower(c.receiver_text).endsWith(lower(receiver))));
    };
    const loc = `${at.path}:${at.line}`;

    if (claim.type === 'resolve') {
      const value = claim.host ?? claim.literal;
      if (value && holds(value)) return done('verified', `The literal ${value} is at ${loc}.`, where);
      return done('unverified', `${loc} exists, but static analysis finds no ${value ? `literal ${value}` : 'host'} there.`, where);
    }
    const siteMatch = sites.some((s) => claim.type !== 'judge' || !claim.destination || s.destination_key === claim.destination);
    if (siteMatch) return done('verified', `${loc} is an inventory call site${sites[0]?.api ? ` (${sites[0].api})` : ''}.`, where);
    for (const value of [claim.literal, claim.host]) {
      if (value && holds(value)) return done('verified', `The literal ${value} is at ${loc}.`, where);
    }
    if (claim.api && callsApi(claim.api)) return done('verified', `${loc} calls ${claim.api}.`, where);
    return done('unverified', `${loc} exists, but static analysis has no matching evidence there.`, where);
  });
}

/**
 * The destinations verified claims resolve: destination key → { host, cite }.
 * Only resolve claims for dynamic and "from X" destinations, first one wins.
 *
 * @param {Array<object>} claims  verifyClaims output
 * @returns {Map<string, {host: string, cite: string}>}
 */
export function auditResolutions(claims) {
  const out = new Map();
  for (const c of Array.isArray(claims) ? claims : []) {
    if (c?.verdict !== 'verified' || c.type !== 'resolve' || !isResolvable(c.destination)) continue;
    const host = c.host ?? hostOf(c.literal);
    if (!host || out.has(c.destination)) continue;
    out.set(c.destination, { host, cite: `${c.path}:${c.line}` });
  }
  return out;
}

function hostOf(literal) {
  if (!literal) return null;
  try {
    return new URL(literal).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** { verified, unverified, rejected } counts. */
export function countVerdicts(claims) {
  const counts = { verified: 0, unverified: 0, rejected: 0 };
  for (const c of Array.isArray(claims) ? claims : []) if (c && c.verdict in counts) counts[c.verdict] += 1;
  return counts;
}
