// External Service Calls view model (EGRS-005, epic 35 FR-197, §6). Pure
// functions over the EGRS-004 egress:* query results: the destination rows
// (name forms, capability chips, runs-when badges, confidence, flags), the
// flagged / rest / Expected grouping and its sort, the capability, when it
// runs and flagged filters, the stat strip, the detail panel text and the
// Packages and Declared tabs.
//
// Phone-home flags are computed by main at query time with the allowlist
// applied; this module only presents them.
import { codeLines } from './securityModel.js';
import { auditResultText } from './egressAuditModel.js';

/** When a site runs, in display order, with its OmBadge tone (§6). */
export const RUNS_WHEN = Object.freeze({
  startup: { k: 'startup', label: 'start-up', tone: 'orange' },
  background: { k: 'background', label: 'background', tone: 'yellow' },
  user: { k: 'user', label: 'user', tone: 'blue' },
  unknown: { k: 'unknown', label: 'unknown', tone: 'neutral' },
});
const WHEN_ORDER = Object.keys(RUNS_WHEN);

/** The catalogue capabilities (epic 35 §3), in the order filters list them. */
export const CAPABILITIES = Object.freeze([
  'http', 'websocket', 'socket', 'dns', 'db', 'queue', 'cloud', 'email', 'telemetry', 'update', 'open_browser', 'exec_net',
]);
const CAP_LABEL = { open_browser: 'open browser', exec_net: 'exec (curl/wget)' };
export const capabilityLabel = (c) => CAP_LABEL[c] ?? c;

export const CONFIDENCE = Object.freeze(['confirmed', 'likely', 'possible']);

/** The destinations table columns, in order. */
export const EGRESS_COLUMNS = Object.freeze([
  { k: 'destination', l: 'Destination' },
  { k: 'capabilities', l: 'Capabilities' },
  { k: 'sites', l: 'Sites' },
  { k: 'when', l: 'When it runs' },
  { k: 'confidence', l: 'Confidence' },
  { k: 'flags', l: 'Flags' },
]);

export const EGRESS_TABS = Object.freeze([
  { k: 'destinations', l: 'Destinations' },
  { k: 'packages', l: 'Packages' },
  { k: 'declared', l: 'Declared' },
  { k: 'audit', l: 'Audit' },
]);
/** A tab id from location state, or Destinations. */
export const normaliseTab = (t) => (EGRESS_TABS.some((x) => x.k === t) ? t : 'destinations');

/** The filters row: capability, when it runs, flagged. */
export const EGRESS_FILTERS = Object.freeze([
  { k: 'capability', l: 'Capability', all: 'All capabilities' },
  { k: 'runsWhen', l: 'When it runs', all: 'Any time' },
  { k: 'flagged', l: 'Flagged', all: 'Flagged or not' },
]);

export const LOWER_BOUND_NOTE =
  'This is a lower bound: URLs built at runtime, reflection, native code and calls inside dependencies are not seen. Only watching the running app is definitive.';
/** Where the note's "Why?" link lands in this screen's help (EGRS-009): the lower-bound question. */
export const LOWER_BOUND_HELP = Object.freeze({ section: 'Common questions', question: 'Why is this a lower bound?' });
export const INSTALLED_UNSEEN_NOTE = 'installed; sends on initialisation; no call site found';

// --- destination rows -------------------------------------------------------------

/**
 * How a destination's name reads: a host (with `local` for loopback), "from X"
 * for an environment variable, or "dynamic".
 */
export function destinationName(d) {
  const key = String(d?.destinationKey ?? '');
  if (key === 'dynamic') return { kind: 'dynamic', text: 'dynamic', prefix: null, local: false };
  if (key.startsWith('from ')) return { kind: 'env', text: d.envNames?.[0] || key.slice(5), prefix: 'from', local: false };
  return { kind: 'host', text: d?.host || key, prefix: null, local: !!d?.isLocal };
}

/** A runs-when badge for one value; anything unrecognised is unknown. */
export const whenBadge = (w) => RUNS_WHEN[w] ?? RUNS_WHEN.unknown;

function whenBadges(list) {
  const set = new Set((Array.isArray(list) ? list : []).map((w) => whenBadge(w).k));
  if (!set.size) set.add('unknown');
  return WHEN_ORDER.filter((k) => set.has(k)).map((k) => RUNS_WHEN[k]);
}

/** One table row from an egress:destinations entry. */
export function destinationRow(d) {
  const installedUnseen = !!d.installedUnseen;
  const confidence = installedUnseen ? 'possible' : CONFIDENCE.includes(d.confidence) ? d.confidence : 'possible';
  const expected = !!d.expected;
  return {
    key: d.destinationKey,
    name: destinationName(d),
    service: d.serviceLabel || (installedUnseen ? d.package : null) || null,
    package: d.package ?? null,
    capabilities: Array.isArray(d.capabilities) ? d.capabilities : [],
    sites: Number(d.siteCount) || 0,
    when: whenBadges(d.runsWhen),
    confidence,
    muted: confidence === 'possible',
    expected,
    flagged: !!d.flagged && !expected,
    reasons: !expected && Array.isArray(d.reasons) ? d.reasons : [],
    local: !!d.isLocal,
    installedUnseen,
    note: installedUnseen ? INSTALLED_UNSEEN_NOTE : null,
    envNames: Array.isArray(d.envNames) ? d.envNames : [],
    // EGRS-008: a host only a verified phone-home audit claim gives; the name stays the inventory's.
    resolved: d.aiResolved?.host ? { host: d.aiResolved.host, cite: d.aiResolved.cite ?? null, label: 'AI-resolved' } : null,
  };
}

/** Most sites first, then by key. */
export function sortDestinations(rows) {
  return [...rows].sort((a, b) => b.sites - a.sites || String(a.key).localeCompare(String(b.key)));
}

/** Flagged first, then the rest, then Expected; each sorted. */
export function groupDestinations(rows) {
  const g = { flagged: [], rest: [], expected: [] };
  for (const r of rows) (r.expected ? g.expected : r.flagged ? g.flagged : g.rest).push(r);
  return { flagged: sortDestinations(g.flagged), rest: sortDestinations(g.rest), expected: sortDestinations(g.expected) };
}

/**
 * Applies the filters. `capability` and `runsWhen` match any of the row's
 * values; `flagged` is 'flagged', 'unflagged' or empty.
 * @param {object[]} rows
 * @param {{capability?: string, runsWhen?: string, flagged?: string}} [F]
 */
export function filterDestinations(rows, F) {
  const f = F || {};
  return rows.filter((r) =>
    (!f.capability || r.capabilities.includes(f.capability)) &&
    (!f.runsWhen || r.when.some((w) => w.k === f.runsWhen)) &&
    (f.flagged !== 'flagged' || r.flagged) &&
    (f.flagged !== 'unflagged' || !r.flagged));
}

/** The filter dropdown options: the capabilities present, every runs-when value, flagged or not. */
export function filterOptions(rows) {
  const present = new Set(rows.flatMap((r) => r.capabilities));
  const caps = [...CAPABILITIES.filter((c) => present.has(c)), ...[...present].filter((c) => !CAPABILITIES.includes(c)).sort()];
  return {
    capability: caps.map((c) => ({ value: c, label: capabilityLabel(c) })),
    runsWhen: WHEN_ORDER.map((k) => ({ value: k, label: RUNS_WHEN[k].label })),
    flagged: [{ value: 'flagged', label: 'Flagged' }, { value: 'unflagged', label: 'Not flagged' }],
  };
}

// --- stat strip -----------------------------------------------------------------

function auditDate(at) {
  if (at == null || at === '') return null;
  const n = typeof at === 'number' ? (at < 1e12 ? at * 1000 : at) : Date.parse(at);
  return Number.isFinite(n) ? new Date(n).toISOString().slice(0, 10) : null;
}

/** The stat strip cells from egress:stats, or [] without stats. */
export function statStrip(stats) {
  if (!stats) return [];
  const n = (v) => String(Number(v) || 0);
  const audit = stats.lastAudit;
  const date = audit ? auditDate(audit.createdAt) : null;
  const result = auditResultText(audit);
  return [
    { k: 'destinations', l: 'destinations', v: n(stats.destinations) },
    { k: 'callSites', l: 'call sites', v: n(stats.callSites) },
    { k: 'phoneHomeFlags', l: 'phone-home flags', v: n(stats.phoneHomeFlags), warn: Number(stats.phoneHomeFlags) > 0 },
    { k: 'telemetrySdks', l: 'telemetry SDKs', v: n(stats.telemetrySdks) },
    { k: 'dynamic', l: 'dynamic', v: n(stats.dynamicCount) },
    {
      k: 'lastAudit', l: 'last audit', v: audit ? date || 'done' : 'never', mono: !audit, result: result || null,
      warn: audit?.status === 'failed',
      tip: audit
        ? ['Phone-home audit' + (date ? ' on ' + date : '') + (result ? ' (' + result + ')' : ''), audit.status === 'failed' ? null : audit.summaryMd].filter(Boolean).join(': ')
        : 'No phone-home audit has run on this commit.',
    },
  ];
}

// --- detail panel -----------------------------------------------------------------

const loc = (p, l) => (p ? p + (l ? ':' + l : '') : '');

/**
 * The evidence for a site's destination: `{ text, code }`, where `code` is an
 * environment variable name shown in mono after `text` ("from" `UPDATE_URL`).
 */
export function evidenceText(site) {
  const e = site?.evidence || {};
  const cand = Array.isArray(e.literalCandidates) ? e.literalCandidates[0] : null;
  const at = cand ? loc(cand.path, cand.line) : loc(site?.path, site?.line);
  const used = loc(site?.path, site?.line);
  switch (e.source) {
    case 'literal': return { text: 'literal at ' + at, code: null };
    case 'constant': return { text: 'constant at ' + at, code: null };
    case 'config': return { text: cand ? 'config key at ' + at : 'config key, used at ' + used, code: null };
    case 'env': return { text: 'from', code: e.envName || '' };
    default: return { text: 'dynamic: built at runtime at ' + used, code: null };
  }
}

/** "reads os.hostname()"; navigator properties read without parentheses. */
export function identityText(api) {
  const a = String(api ?? '');
  return 'reads ' + (/^navigator\./.test(a) || a.includes('(') ? a : a + '()');
}

/** A call site in the detail panel, with its code snippet (±3 lines) when the content is known. */
export function siteRow(site, content) {
  return {
    key: site.path + ':' + site.line + ':' + (site.api ?? ''),
    path: site.path,
    line: site.line,
    loc: loc(site.path, site.line),
    api: site.api ?? null,
    capability: site.capability ?? null,
    package: site.package ?? null,
    when: whenBadge(site.runsWhen),
    evidence: evidenceText(site),
    identity: (Array.isArray(site.identityReads) ? site.identityReads : []).map(identityText),
    code: codeLines(content, site.line, site.line, 3),
  };
}

// --- Packages and Declared tabs ---------------------------------------------------------

/** Network-capable packages: used first, then installed-but-unseen, each by name. */
export function packageRows(packages) {
  return (Array.isArray(packages) ? packages : [])
    .map((p) => {
      const used = p.state === 'used';
      return {
        key: p.ecosystem + ':' + p.package + '@' + p.version,
        name: p.package,
        version: p.version ?? '',
        ecosystem: p.ecosystem ?? '',
        direct: p.isDirect ? 'direct' : 'transitive',
        used,
        stateLabel: used ? 'used' : 'installed, unseen',
        tone: used ? 'green' : 'yellow',
        service: p.serviceLabel ?? null,
        capabilities: Array.isArray(p.capabilities) ? p.capabilities : [],
        sites: Number(p.siteCount) || 0,
        initPhonesHome: !!p.initPhonesHome,
      };
    })
    .sort((a, b) => Number(b.used) - Number(a.used) || a.name.localeCompare(b.name) || String(a.version).localeCompare(String(b.version)));
}

const DECLARED_SOURCES = [
  { k: 'infra', l: 'Infrastructure services' },
  { k: 'csp', l: 'CSP connect-src entries' },
  { k: 'env_name', l: 'Endpoint-like environment variables' },
];

/** Declared services grouped by source (infrastructure, CSP, env names); empty groups are left out. */
export function declaredGroups(declared) {
  const list = Array.isArray(declared) ? declared : [];
  return DECLARED_SOURCES.map((s) => ({
    ...s,
    rows: list.filter((d) => d.source === s.k).map((d) => ({
      key: [d.source, d.name, d.path, d.line].join(':'),
      name: d.name,
      path: d.path ?? null,
      line: d.line ?? null,
      loc: loc(d.path, d.line),
      detail: d.detail?.image || d.detail?.host || d.detail?.kind || '',
    })),
  })).filter((g) => g.rows.length);
}

// --- expected services (EGRS-006, epic 35 §3) ------------------------------------
// Entries are { kind: 'host' | 'env', value }, saved by main's per-repo
// allowlist store (EGRS-004), which validates again. Flags are computed at
// query time, so a change shows on the next egress:* query without a re-run.

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HOST_LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6 = /^\[?[0-9a-f]*:[0-9a-f:.]*\]?$/;
export const EXPECTED_INPUT_ERROR =
  'Enter a host such as api.github.com, a pattern such as *.amazonaws.com, or an environment variable name such as API_URL.';

/**
 * Reads what the user typed in the Expected external services card. An
 * identifier with an underscore or a capital letter is an environment variable
 * name; anything else is a host or *.domain pattern (lower-cased).
 * @returns {{ok: true, entry: {kind: 'host'|'env', value: string}} | {ok: false, message: string}}
 */
export function parseExpectedInput(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return { ok: false, message: EXPECTED_INPUT_ERROR };
  if (ENV_NAME.test(raw) && /[A-Z_]/.test(raw)) return { ok: true, entry: { kind: 'env', value: raw } };
  const value = raw.toLowerCase().replace(/\.$/, '');
  const wild = value.startsWith('*.');
  const host = wild ? value.slice(2) : value;
  const ip = IPV4.test(host) || (host.includes(':') && IPV6.test(host));
  const ok = host && host.length <= 253 && (ip ? !wild : host.split('.').every((l) => HOST_LABEL.test(l)));
  return ok ? { ok: true, entry: { kind: 'host', value } } : { ok: false, message: EXPECTED_INPUT_ERROR };
}

/** The allowlist entry "Mark as expected" adds: the host, the env var name for "from X", or null (dynamic). */
export function expectedEntryFor(d) {
  const key = String(d?.destinationKey ?? d?.key ?? '');
  if (key === 'dynamic') return null;
  if (key.startsWith('from ')) {
    const name = d.envNames?.[0] || key.slice(5);
    return name ? { kind: 'env', value: name } : null;
  }
  const host = String(d?.host || key).toLowerCase().replace(/\.$/, '');
  return host ? { kind: 'host', value: host } : null;
}

/** The entries that make a destination expected (main's isExpectedDestination rule). */
export function matchingEntries(d, entries) {
  const host = d?.host ? String(d.host).toLowerCase().replace(/\.$/, '') : null;
  const envNames = Array.isArray(d?.envNames) ? d.envNames : [];
  return (Array.isArray(entries) ? entries : []).filter((e) => e?.kind === 'env' ? envNames.includes(e.value)
    : e?.kind === 'host' && host && (String(e.value).startsWith('*.')
      ? host.endsWith(e.value.slice(1)) && host.length > e.value.length - 1
      : host === e.value));
}
