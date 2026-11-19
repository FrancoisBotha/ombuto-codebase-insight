// Deterministic outbound guard (GUARD-001, FR-071, FR-072 detection/action half).
//
// Pure main-process module: given the payload text that would go to a remote
// provider and the guard settings, it runs three checks and returns findings
// plus an overall decision. It performs no network I/O and stores nothing.
//
//   secrets  - the Epic 9 shared secret rules (src/shared/secretRules.js), unchanged
//   pii      - emails, phones, IPv4/IPv6, Luhn-valid cards, SA ID numbers
//   denyList - user-defined terms and paths
//
// Each check has an action: off | warn | redact | block. The decision is the
// strongest action among the findings (block > warn > redact), or 'send'.
//
// Finding: { tier, rule, action, span: { start, end }, excerpt }
//   tier    'secret' | 'pii' | 'denyList'
//   span    UTF-16 offsets into the payload, end exclusive
//   excerpt the flagged text; for secrets the masked preview, never the value
import { detect as detectSecrets } from '../../../shared/secretRules.js';
import { detectPii, PII_RULE_TYPES } from './piiRules.js';
import { detectDenyList } from './denyList.js';

export const GUARD_CHECKS = Object.freeze(['secrets', 'pii', 'denyList']);
export const GUARD_ACTIONS = Object.freeze(['off', 'warn', 'redact', 'block']);
export const DECISIONS = Object.freeze(['send', 'redact', 'warn', 'block']);

/** FR-072 defaults: redact secrets, warn on PII, block deny-list hits. */
export const DEFAULT_GUARD_ACTIONS = Object.freeze({ secrets: 'redact', pii: 'warn', denyList: 'block' });

/** Tier reported on findings for each check. */
const TIER_OF_CHECK = Object.freeze({ secrets: 'secret', pii: 'pii', denyList: 'denyList' });
const TIER_LABEL = Object.freeze({ secret: 'secrets', pii: 'PII', denyList: 'deny-list' });
/** Lower rank wins when merged spans need one placeholder type. */
const TIER_RANK = Object.freeze({ secret: 0, pii: 1, denyList: 2 });
/** Decision precedence: block > warn > redact > send. */
const DECISION_RANK = Object.freeze({ send: 0, redact: 1, warn: 2, block: 3 });

const RULE_LABELS = {
  email: ['email', 'emails'],
  phone: ['phone number', 'phone numbers'],
  ipv4: ['IPv4 address', 'IPv4 addresses'],
  ipv6: ['IPv6 address', 'IPv6 addresses'],
  card: ['card number', 'card numbers'],
  'national-id-za': ['national ID number', 'national ID numbers'],
  term: ['term', 'terms'],
  path: ['path', 'paths'],
};

/** Resolve per-check actions, falling back to the default for missing or invalid values. */
export function resolveActions(actions) {
  const out = {};
  for (const check of GUARD_CHECKS) {
    const value = actions && typeof actions === 'object' ? actions[check] : undefined;
    out[check] = GUARD_ACTIONS.includes(value) ? value : DEFAULT_GUARD_ACTIONS[check];
  }
  return out;
}

function lineStartsOf(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** Secret findings carry 1-based line/column (endColumn exclusive); convert to offsets. */
function secretFindings(text, action) {
  const lineStarts = lineStartsOf(text);
  const offset = (line, column) => lineStarts[line - 1] + column - 1;
  return detectSecrets(text).map((f) => ({
    tier: 'secret',
    rule: f.ruleId,
    action,
    span: { start: offset(f.line, f.column), end: offset(f.endLine, f.endColumn) },
    excerpt: f.maskedPreview,
  }));
}

function spanFindings(text, tier, action, hits) {
  return hits.map((h) => ({
    tier,
    rule: h.rule,
    action,
    span: { start: h.start, end: h.end },
    excerpt: text.slice(h.start, h.end),
  }));
}

/** Placeholder type of a finding: 'secret' for any secret rule, else the rule's type (ipv4 -> ip). */
function placeholderType(f) {
  if (f.tier === 'secret') return 'secret';
  return PII_RULE_TYPES[f.rule] || f.rule || f.tier || 'redacted';
}

/**
 * Replace every finding's span in `text` with a typed placeholder such as
 * [REDACTED:secret]. Overlapping and touching spans are merged into one
 * placeholder so no fragment of a flagged value survives; a merged span takes
 * the type of its highest-priority tier (secret > pii > denyList).
 *
 * @param {string} text
 * @param {Array<{tier?: string, rule?: string, span: {start: number, end: number}}>} findings
 */
export function redactText(text, findings) {
  if (typeof text !== 'string' || !Array.isArray(findings) || findings.length === 0) return text;
  const spans = findings
    .filter((f) => f && f.span && Number.isInteger(f.span.start) && Number.isInteger(f.span.end) && f.span.end > f.span.start)
    .map((f) => ({
      start: Math.max(0, f.span.start),
      end: Math.min(text.length, f.span.end),
      rank: TIER_RANK[f.tier] ?? 9,
      type: placeholderType(f),
    }))
    .sort((a, b) => a.start - b.start || b.end - a.end);

  const merged = [];
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
      if (s.rank < last.rank) {
        last.rank = s.rank;
        last.type = s.type;
      }
    } else {
      merged.push({ ...s });
    }
  }

  let out = '';
  let pos = 0;
  for (const m of merged) {
    out += text.slice(pos, m.start) + `[REDACTED:${m.type}]`;
    pos = m.end;
  }
  return out + text.slice(pos);
}

/** "2 emails, 1 card number" for a list of findings. */
function countPhrase(findings) {
  const counts = new Map();
  for (const f of findings) counts.set(f.rule, (counts.get(f.rule) || 0) + 1);
  return [...counts]
    .map(([rule, n]) => {
      const [one, many] = RULE_LABELS[rule] || [rule, rule];
      return `${n} ${n === 1 ? one : many}`;
    })
    .join(', ');
}

/** "secrets: 1 secret (aws-access-key-id); PII: 1 email" grouped by tier. */
function summary(findings) {
  const byTier = new Map();
  for (const f of findings) {
    if (!byTier.has(f.tier)) byTier.set(f.tier, []);
    byTier.get(f.tier).push(f);
  }
  return [...byTier]
    .sort(([a], [b]) => TIER_RANK[a] - TIER_RANK[b])
    .map(([tier, list]) => {
      if (tier === 'secret') {
        const rules = [...new Set(list.map((f) => f.rule))].join(', ');
        return `${TIER_LABEL[tier]}: ${list.length} ${list.length === 1 ? 'secret' : 'secrets'} (${rules})`;
      }
      return `${TIER_LABEL[tier]}: ${countPhrase(list)}`;
    })
    .join('; ');
}

function reasonFor(decision, findings) {
  const withAction = (a) => findings.filter((f) => f.action === a);
  const redactNote = () => {
    const r = withAction('redact');
    return r.length ? ` These will be redacted: ${summary(r)}.` : '';
  };
  switch (decision) {
    case 'block':
      return `Blocked, not sent. The guard's block action matched ${summary(withAction('block'))}.`;
    case 'warn':
      return `Needs your confirmation before sending. Flagged ${summary(withAction('warn'))}.${redactNote()}`;
    case 'redact':
      return `Sent with redaction. Redacted ${summary(withAction('redact'))}.`;
    default:
      return 'No findings; the payload is sent unchanged.';
  }
}

/**
 * Run the guard over a payload.
 *
 * @param {string} text  the exact text that would be sent
 * @param {object} [settings]
 * @param {{secrets?: string, pii?: string, denyList?: string}} [settings.actions]
 * @param {string[]} [settings.denyTerms]
 * @param {string[]} [settings.denyPaths]
 * @returns {{
 *   decision: 'send' | 'redact' | 'warn' | 'block',
 *   reason: string,
 *   findings: Array<{tier: string, rule: string, action: string, span: {start: number, end: number}, excerpt: string}>,
 *   redactedText: string,     // payload with redact-action spans replaced
 *   allRedactedText: string,  // payload with every finding's span replaced ("Send redacted")
 *   actions: object,          // the resolved per-check actions
 * }}
 */
export function runGuard(text, settings = {}) {
  const payload = typeof text === 'string' ? text : '';
  const actions = resolveActions(settings?.actions);
  const raw = [];

  if (payload) {
    if (actions.secrets !== 'off') raw.push(...secretFindings(payload, actions.secrets));
    if (actions.pii !== 'off') {
      raw.push(...spanFindings(payload, TIER_OF_CHECK.pii, actions.pii, detectPii(payload)));
    }
    if (actions.denyList !== 'off') {
      const hits = detectDenyList(payload, { terms: settings?.denyTerms, paths: settings?.denyPaths });
      raw.push(...spanFindings(payload, TIER_OF_CHECK.denyList, actions.denyList, hits));
    }
  }

  raw.sort((a, b) => a.span.start - b.span.start || TIER_RANK[a.tier] - TIER_RANK[b.tier]);

  let decision = 'send';
  for (const f of raw) if (DECISION_RANK[f.action] > DECISION_RANK[decision]) decision = f.action;

  const redactedText = redactText(payload, raw.filter((f) => f.action === 'redact'));
  const allRedactedText = redactText(payload, raw);
  const findings = raw.map(({ tier, rule, action, span, excerpt }) => ({ tier, rule, action, span, excerpt }));

  return { decision, reason: reasonFor(decision, raw), findings, redactedText, allRedactedText, actions };
}
