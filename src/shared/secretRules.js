// Shared secret-rules module (FR-056, NFR-015).
//
// Pure detection of committed credentials in text: gitleaks-style provider
// regexes plus a keyword-anchored generic high-entropy rule. It is used by the
// worker's deps_secrets stage and, later, by the main-process outbound AI
// guard (Epic 11), so it must stay free of any pipeline, database, worker or
// main-process dependency. It imports nothing.
//
// The full secret value never leaves this module: findings carry only a
// position, a masked preview and the value's entropy.

/** Severity classes: provider-specific keys vs generic entropy-only hits. */
export const SEVERITY_PROVIDER = 'provider';
export const SEVERITY_ENTROPY = 'entropy';

/** Minimum Shannon entropy (bits per char) for the generic rule. */
export const GENERIC_ENTROPY_THRESHOLD = 3.5;
const GENERIC_MIN_LENGTH = 16;

const PLACEHOLDER_PASSWORD = /^(?:\$|\{\{|<|%|\*+$|x{3,}$|(?:password|passwd|pass|pwd|secret|changeme)$)/i;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH_HEX = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9a-f]{96}|[0-9a-f]{128})$/i; // sha1 / git, sha256, sha384, sha512
const SRI_HASH = /^sha(?:1|224|256|384|512)-/i;
const GO_SUM_HASH = /^h1:/;

/**
 * Generic-rule filter: true when a candidate value is an ordinary hash,
 * identifier or placeholder rather than a secret.
 */
function isOrdinaryValue(value) {
  if (UUID.test(value) || HASH_HEX.test(value) || SRI_HASH.test(value) || GO_SUM_HASH.test(value)) {
    return true;
  }
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) return true;
  return false;
}

// --- known public client keys (FR-254) -------------------------------------
//
// Some keys are public by design: they ship to every browser that loads the
// page. The generic rule must not report them. Each check is tied to the
// provider's own key name and config shape, so a same-shaped admin or secret
// key next to them is still reported.

/** Lines either side of an Algolia apiKey searched for appId and indexName. */
const ALGOLIA_NEARBY_LINES = 3;
/** Characters scanned back / forward for the enclosing object. */
const OBJECT_SCAN_LIMIT = 4000;

const STRIPE_PUBLISHABLE = /^pk_(?:live|test)_/;
const SENTRY_DSN = /^https:\/\/([A-Za-z0-9]+)(?::[A-Za-z0-9]+)?@[A-Za-z0-9.-]+(?::\d+)?\/(?:[A-Za-z0-9._-]+\/)*\d+\/?$/;
const SENTRY_DSN_ASSIGNED = /(?<![A-Za-z0-9])dsn['"]?\s*(?::=|=>|[:=])\s*['"`]?(https:\/\/[^\s'"`]+)/gi;
const APP_ID_KEY = /(?<![A-Za-z0-9])app_?id['"]?\s*(?::=|=>|[:=])/i;
const INDEX_NAME_KEY = /(?<![A-Za-z0-9])index_?name['"]?\s*(?::=|=>|[:=])/i;
const ALGOLIA_OBJECT_NAME = /(?<![A-Za-z0-9_$])['"]?(?:algolia|docsearch)['"]?\s*(?:[:=]|\()\s*$/i;
const FIREBASE_SIBLING_KEY = /(?<![A-Za-z0-9])['"]?(?:authDomain|projectId)['"]?\s*[:=]/;

/** Last segment of a dotted / quoted key name: `themeConfig.algolia.apiKey` -> `apiKey`. */
function bareKeyName(keyName) {
  if (typeof keyName !== 'string') return '';
  const parts = keyName.replace(/['"`]/g, '').split('.');
  return parts[parts.length - 1];
}

/**
 * `context` is the surrounding source: a string, or `{ text, index }` with
 * the value's offset in `text`. Without an offset the value is looked up in
 * the text; -1 means "not located" and the checks use the whole text.
 */
function normaliseContext(context, value) {
  if (context && typeof context === 'object' && typeof context.text === 'string') {
    const index = Number.isInteger(context.index) ? context.index : context.text.indexOf(value);
    return { text: context.text, index };
  }
  const text = typeof context === 'string' ? context : '';
  return { text, index: text.indexOf(value) };
}

/** The lines within `radius` lines of `index` (the whole text when index is -1). */
function nearbyLines(text, index, radius) {
  if (index < 0) return text;
  let from = index;
  for (let n = 0; from > 0; from--) {
    if (text[from - 1] === '\n' && ++n > radius) break;
  }
  let to = index;
  for (let n = 0; to < text.length; to++) {
    if (text[to] === '\n' && ++n > radius) break;
  }
  return text.slice(from, to);
}

/**
 * The innermost `{ ... }` around `index`: its body and the text just before
 * the opening brace. Brace counting ignores strings; good enough for config
 * objects. Null when there is none within OBJECT_SCAN_LIMIT.
 */
function enclosingObject(text, index) {
  if (index < 0) return null;
  let depth = 0;
  let open = -1;
  for (let i = index - 1; i >= 0 && index - i <= OBJECT_SCAN_LIMIT; i--) {
    const ch = text[i];
    if (ch === '}') depth++;
    else if (ch === '{') {
      if (depth === 0) {
        open = i;
        break;
      }
      depth--;
    }
  }
  if (open === -1) return null;
  depth = 0;
  let close = Math.min(text.length, open + OBJECT_SCAN_LIMIT * 2);
  for (let i = index; i < text.length && i - open <= OBJECT_SCAN_LIMIT * 2; i++) {
    const ch = text[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      if (depth === 0) {
        close = i;
        break;
      }
      depth--;
    }
  }
  // Only the object's own keys count: drop nested objects from the body.
  let body = text.slice(open + 1, close);
  for (let prev = ''; prev !== body; ) {
    prev = body;
    body = body.replace(/\{[^{}]*\}/g, '');
  }
  return { body, before: text.slice(Math.max(0, open - 200), open) };
}

function isSentryDsn(value, key, text, index) {
  if (/dsn$/i.test(key) && SENTRY_DSN.test(value)) return true;
  // The generic rule may capture only the DSN's key part: look for a DSN
  // assignment on the value's own line.
  for (const m of nearbyLines(text, index, 0).matchAll(SENTRY_DSN_ASSIGNED)) {
    const url = m[1];
    const dsn = SENTRY_DSN.exec(url);
    if (dsn && (url === value || dsn[1] === value)) return true;
  }
  return false;
}

function isAlgoliaSearchKey(key, text, index) {
  if (key.toLowerCase() !== 'apikey') return false;
  const near = nearbyLines(text, index, ALGOLIA_NEARBY_LINES);
  if (APP_ID_KEY.test(near) && INDEX_NAME_KEY.test(near)) return true;
  const obj = enclosingObject(text, index);
  return obj !== null && ALGOLIA_OBJECT_NAME.test(obj.before);
}

function isFirebaseWebKey(key, text, index) {
  if (key.toLowerCase() !== 'apikey') return false;
  const obj = index < 0 ? { body: text } : enclosingObject(text, index);
  return obj !== null && FIREBASE_SIBLING_KEY.test(obj.body);
}

/**
 * True when a generic-rule match is a client key that is public by design
 * (FR-254): an Algolia search key, a Stripe publishable key, a Firebase web
 * apiKey or a Sentry DSN. Admin and secret keys of the same shape are not.
 *
 * @param {{ value: string, keyName?: string, context?: string | { text: string, index?: number } }} match
 *   value: the matched secret; keyName: the key it is assigned to;
 *   context: the surrounding source (or the whole text with the value's offset).
 */
export function isPublicClientKey({ value, keyName, context } = {}) {
  if (typeof value !== 'string' || value === '') return false;
  if (STRIPE_PUBLISHABLE.test(value)) return true;
  const key = bareKeyName(keyName);
  const { text, index } = normaliseContext(context, value);
  return isSentryDsn(value, key, text, index) || isAlgoliaSearchKey(key, text, index) || isFirebaseWebKey(key, text, index);
}

/**
 * Rule catalogue. Each rule has one or more patterns; `group` is the capture
 * group holding the secret (0 = whole match). Patterns use the `d` flag so
 * group offsets are available. Order matters: when spans overlap, the earlier
 * rule wins, and the generic rule is always last.
 */
const RULES = [
  {
    id: 'private-key',
    title: 'Private key',
    severity: SEVERITY_PROVIDER,
    patterns: [
      {
        regex: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\s\S]{16,16384}?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/dg,
        group: 0,
      },
    ],
    // The header names the key type and is not secret; the body is.
    preview: (secret) => `${secret.slice(0, secret.indexOf('-----', 5) + 5)}${'*'.repeat(12)}`,
    entropyOf: (secret) =>
      secret
        .replace(/-----(?:BEGIN|END)[^-]*-----/g, '')
        .replace(/\\n|\s/g, ''),
  },
  {
    id: 'aws-access-key-id',
    title: 'AWS access key ID',
    severity: SEVERITY_PROVIDER,
    patterns: [
      { regex: /(?<![A-Za-z0-9])((?:AKIA|ASIA|ABIA|ACCA|A3T[A-Z0-9])[A-Z0-9]{16})(?![A-Za-z0-9])/dg, group: 1 },
    ],
  },
  {
    id: 'aws-secret-access-key',
    title: 'AWS secret access key',
    severity: SEVERITY_PROVIDER,
    patterns: [
      {
        regex: /(?:aws_?secret_?access_?key|aws_?secret_?key|secret_?access_?key)['"]?\s*(?::=|=>|[:=])\s*['"]?([A-Za-z0-9/+]{40})(?![A-Za-z0-9/+=])/dgi,
        group: 1,
      },
    ],
  },
  {
    id: 'gcp-service-account-key',
    title: 'GCP service-account key',
    severity: SEVERITY_PROVIDER,
    patterns: [{ regex: /"private_key_id"\s*:\s*"([a-f0-9]{40})"/dg, group: 1 }],
  },
  {
    id: 'gcp-api-key',
    title: 'GCP API key',
    severity: SEVERITY_PROVIDER,
    patterns: [{ regex: /(?<![A-Za-z0-9_-])(AIza[0-9A-Za-z_-]{35})(?![A-Za-z0-9_-])/dg, group: 1 }],
  },
  {
    id: 'azure-storage-connection-string',
    title: 'Azure storage account key',
    severity: SEVERITY_PROVIDER,
    patterns: [{ regex: /AccountKey\s*=\s*([A-Za-z0-9+/]{86}==)/dgi, group: 1 }],
  },
  {
    id: 'azure-shared-access-key',
    title: 'Azure shared access key',
    severity: SEVERITY_PROVIDER,
    patterns: [{ regex: /SharedAccessKey\s*=\s*([A-Za-z0-9+/]{43}=)/dgi, group: 1 }],
  },
  {
    id: 'github-token',
    title: 'GitHub token',
    severity: SEVERITY_PROVIDER,
    patterns: [
      {
        regex: /(?<![A-Za-z0-9_])(gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{82})(?![A-Za-z0-9_])/dg,
        group: 1,
      },
    ],
  },
  {
    id: 'slack-token',
    title: 'Slack token',
    severity: SEVERITY_PROVIDER,
    patterns: [{ regex: /(?<![A-Za-z0-9-])(xox[abposr]-[0-9]{6,}-[0-9A-Za-z-]{8,})/dg, group: 1 }],
  },
  {
    id: 'slack-webhook',
    title: 'Slack webhook URL',
    severity: SEVERITY_PROVIDER,
    patterns: [
      {
        regex: /https:\/\/hooks\.slack\.com\/(?:services|workflows)\/(T[A-Z0-9]{6,}\/B[A-Z0-9]{6,}\/[A-Za-z0-9]{20,})/dg,
        group: 1,
      },
    ],
  },
  {
    id: 'stripe-key',
    title: 'Stripe secret key',
    severity: SEVERITY_PROVIDER,
    patterns: [
      { regex: /(?<![A-Za-z0-9_])((?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,})(?![A-Za-z0-9_])/dg, group: 1 },
    ],
  },
  {
    id: 'jwt',
    title: 'JSON Web Token',
    severity: SEVERITY_PROVIDER,
    patterns: [
      {
        regex: /(?<![A-Za-z0-9_-])(eyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,})(?![A-Za-z0-9_.-])/dg,
        group: 1,
      },
    ],
  },
  {
    id: 'database-connection-string',
    title: 'Database connection string with password',
    severity: SEVERITY_PROVIDER,
    patterns: [
      {
        // scheme://user:password@host
        regex: /(?<![A-Za-z0-9+])(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?|mssql|sqlserver|oracle|cockroachdb|jdbc:[a-z]+):\/\/[^\s:/@'"]*:([^\s@'"/]+)@[^\s'"]+/dgi,
        group: 1,
      },
      {
        // ADO.NET / ODBC style: Server=...;...;Password=...;
        regex: /(?:Server|Data Source|Host|Address)\s*=[^;'"\n]*;(?:[^;'"\n]*;)*?\s*(?:Password|Pwd)\s*=\s*([^;'"\s]+)/dgi,
        group: 1,
      },
    ],
    accept: (secret) => !PLACEHOLDER_PASSWORD.test(secret),
  },
  {
    id: 'generic-high-entropy',
    title: 'High-entropy secret',
    severity: SEVERITY_ENTROPY,
    patterns: [
      {
        regex: /(?<![A-Za-z0-9])([A-Za-z0-9_.-]*?(?:api[_.-]?key|apikey|secret|token|passw(?:or)?d|pwd|credentials?|auth[_.-]?key|access[_.-]?key|private[_.-]?key|admin[_.-]?key)[A-Za-z0-9_.-]*)['"]?\s*(?::=|=>|[:=])\s*['"]?([A-Za-z0-9+/=_-]{16,})(?![A-Za-z0-9+/=_-])/dgi,
        group: 2,
        keyGroup: 1,
      },
    ],
    // Known public client keys are not findings (FR-254).
    publicClientKeys: true,
    accept: (secret) =>
      secret.length >= GENERIC_MIN_LENGTH &&
      !isOrdinaryValue(secret) &&
      shannonEntropy(secret) >= GENERIC_ENTROPY_THRESHOLD,
  },
];

/** Public rule metadata (no regexes): id, title and severity class. */
export const SECRET_RULES = Object.freeze(
  RULES.map(({ id, title, severity }) => Object.freeze({ id, title, severity })),
);

/** Shannon entropy of `value` in bits per character. */
export function shannonEntropy(value) {
  if (!value) return 0;
  const counts = new Map();
  for (const ch of value) counts.set(ch, (counts.get(ch) || 0) + 1);
  const n = value.length;
  let h = 0;
  for (const c of counts.values()) {
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * Mask a secret, keeping at most a short prefix and suffix:
 * 20+ chars keep 4 + 4 (AKIA************WXYZ), 12-19 chars keep 2 + 2,
 * anything shorter is fully masked. The run of stars is capped at 12 so the
 * preview does not reveal long secrets' exact length.
 */
export function maskSecret(secret) {
  const s = typeof secret === 'string' ? secret : '';
  let keep = 0;
  if (s.length >= 20) keep = 4;
  else if (s.length >= 12) keep = 2;
  if (keep === 0) return '*'.repeat(8);
  const stars = Math.min(s.length - keep * 2, 12);
  return `${s.slice(0, keep)}${'*'.repeat(stars)}${s.slice(-keep)}`;
}

function lineStartsOf(text) {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** 1-based { line, column } of a character offset. */
function positionOf(lineStarts, offset) {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (lineStarts[mid] <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo + 1, column: offset - lineStarts[lo] + 1 };
}

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * Detect secrets in `text`.
 *
 * Returns findings in text order:
 *   { ruleId, severity: 'provider' | 'entropy', line, column, endLine,
 *     endColumn, maskedPreview, entropy }
 * Lines and columns are 1-based; endColumn is exclusive. The span covers the
 * secret value itself. No field contains the full secret value.
 *
 * @param {string} text
 * @param {{ includeEntropy?: boolean }} [options] includeEntropy=false skips
 *   the generic high-entropy rule.
 */
export function detect(text, options = {}) {
  if (typeof text !== 'string' || text.length === 0) return [];
  const includeEntropy = options.includeEntropy !== false;

  const accepted = []; // { start, end, finding }
  const overlaps = (start, end) => accepted.some((a) => start < a.end && end > a.start);

  for (const rule of RULES) {
    if (!includeEntropy && rule.severity === SEVERITY_ENTROPY) continue;
    for (const { regex, group, keyGroup } of rule.patterns) {
      regex.lastIndex = 0;
      for (const m of text.matchAll(regex)) {
        const secret = m[group];
        if (!secret) continue;
        const [start, end] = m.indices[group];
        if (rule.accept && !rule.accept(secret)) continue;
        if (overlaps(start, end)) continue;
        if (
          rule.publicClientKeys &&
          isPublicClientKey({ value: secret, keyName: keyGroup ? m[keyGroup] : '', context: { text, index: start } })
        ) {
          continue;
        }
        accepted.push({ start, end, rule, secret });
      }
    }
  }

  accepted.sort((a, b) => a.start - b.start);
  const lineStarts = lineStartsOf(text);
  return accepted.map(({ start, end, rule, secret }) => {
    const from = positionOf(lineStarts, start);
    const to = positionOf(lineStarts, end);
    const entropySource = rule.entropyOf ? rule.entropyOf(secret) : secret;
    return {
      ruleId: rule.id,
      severity: rule.severity,
      line: from.line,
      column: from.column,
      endLine: to.line,
      endColumn: to.column,
      maskedPreview: rule.preview ? rule.preview(secret) : maskSecret(secret),
      entropy: round2(shannonEntropy(entropySource)),
    };
  });
}
