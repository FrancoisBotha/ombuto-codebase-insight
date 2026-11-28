// Author identity and author-kind rules, epic 46 (FR-224, NFR-080). Pure
// functions: Transform (AUTHID-004) feeds them the raw_author rows and the
// user's aliases and writes the result to metric_author; Repository Settings
// (AUTHID-010) shows the suggestions. Nothing here reads git or the database.
//
// Automatic merge rules, deterministic, applied in this order (MERGE_RULES):
//   a. mailmap: equal (mailmapName, mailmapEmail), the email compared
//      case-insensitively, when both are stored and at least one of the
//      records is actually remapped by .mailmap;
//   b. email: the same email, compared case-insensitively;
//   c. noreply: the same GitHub noreply account, i.e.
//      <id>+<login>@users.noreply.github.com with the same numeric id, or the
//      same login (with or without the id prefix), compared case-insensitively;
//   d. alias: a user alias {authorId, mergeWith: otherAuthorId}.
// A record's mergeRule is the first rule that links it to another record of
// its group ('none' when it is alone). Rules never compare names (NFR-080):
// two records with the same name only become a suggestion (suggestMerges).
//
// Kinds: classifyAuthorKind labels a record agent (KNOWN_AGENTS), bot
// (KNOWN_BOTS or a name ending in "[bot]") or human; agent wins over bot. An
// identity is human if any record in it is human, else agent if any is an
// agent, else bot. A user alias {authorId, kind} overrides the kind of the
// whole identity that record ends up in.
//
// A user alias {authorId, standalone: true} takes the record out of rules
// a to c, so it is its own identity unless an explicit alias merges it.

/** The kinds an author identity can have. */
export const AUTHOR_KINDS = Object.freeze({
  HUMAN: 'human',
  BOT: 'bot',
  AGENT: 'agent',
});

/** How a record joined its identity (metric_author.merge_rule). */
export const MERGE_RULES = Object.freeze({
  NONE: 'none',
  MAILMAP: 'mailmap',
  EMAIL: 'email',
  NOREPLY: 'noreply',
  ALIAS: 'alias',
});

/**
 * Known AI coding agents. To add one: append an entry with a short `id`, a
 * `label`, and any of `names` (exact author names, lowercase), `emails`
 * (exact addresses, lowercase) and `emailPatterns` (RegExps tested against
 * the lowercased email). A match on any of them makes the record an agent.
 * Don't list a bare first name (a person can be called Claude): match those
 * on the address instead.
 */
export const KNOWN_AGENTS = Object.freeze([
  {
    id: 'cursor',
    label: 'Cursor Agent',
    names: ['cursor agent', 'cursor[bot]'],
    emails: ['cursoragent@cursor.com'],
  },
  {
    id: 'devin',
    label: 'Devin',
    names: ['devin-ai-integration[bot]', 'devin ai'],
    emailPatterns: [/^\d+\+devin-ai-integration(\[bot\])?@users\.noreply\.github\.com$/],
  },
  {
    id: 'copilot',
    label: 'GitHub Copilot',
    names: ['copilot-swe-agent[bot]', 'copilot'],
    emailPatterns: [/^\d+\+(copilot|copilot-swe-agent(\[bot\])?)@users\.noreply\.github\.com$/],
  },
  {
    id: 'jules',
    label: 'Google Jules',
    names: ['google-labs-jules[bot]'],
    emailPatterns: [/^\d+\+google-labs-jules(\[bot\])?@users\.noreply\.github\.com$/],
  },
  {
    id: 'claude',
    label: 'Claude',
    names: ['claude[bot]'],
    emails: ['noreply@anthropic.com'],
    emailPatterns: [/^\d+\+claude(\[bot\])?@users\.noreply\.github\.com$/],
  },
  {
    id: 'codex',
    label: 'OpenAI Codex',
    names: ['chatgpt-codex-connector[bot]'],
    emailPatterns: [/^\d+\+chatgpt-codex-connector(\[bot\])?@users\.noreply\.github\.com$/],
  },
  {
    id: 'openhands',
    label: 'OpenHands',
    names: ['openhands-agent', 'openhands-ai[bot]'],
    emails: ['openhands@all-hands.dev'],
  },
  {
    id: 'amazon-q',
    label: 'Amazon Q Developer',
    names: ['amazon-q-developer[bot]'],
  },
  {
    id: 'sweep',
    label: 'Sweep',
    names: ['sweep-ai[bot]'],
  },
]);

/**
 * Known automation bots that don't end in "[bot]". Same shape as
 * KNOWN_AGENTS; a match makes the record a bot (unless it is also an agent).
 */
export const KNOWN_BOTS = Object.freeze([
  { id: 'dependabot', names: ['dependabot', 'dependabot-preview'], emails: ['support@dependabot.com'] },
  { id: 'renovate', names: ['renovate', 'renovate-bot'], emails: ['bot@renovateapp.com'] },
  { id: 'github-actions', names: ['github-actions', 'github action', 'github actions'], emails: ['action@github.com'] },
  { id: 'github', names: [], emails: ['noreply@github.com'] },
  { id: 'greenkeeper', names: ['greenkeeper'], emails: ['support@greenkeeper.io'] },
  { id: 'semantic-release', names: ['semantic-release-bot'], emails: ['semantic-release-bot@martynus.net'] },
  { id: 'snyk', names: ['snyk bot', 'snyk-bot'], emails: ['snyk-bot@snyk.io'] },
]);

const BOT_NAME_SUFFIX = /\[bot\]$/i;
const GITHUB_NOREPLY = /^(?:(\d+)\+)?([^@+]+)@users\.noreply\.github\.com$/;
const KIND_VALUES = new Set(Object.values(AUTHOR_KINDS));
const RULE_ORDER = [MERGE_RULES.MAILMAP, MERGE_RULES.EMAIL, MERGE_RULES.NOREPLY, MERGE_RULES.ALIAS];

function lower(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function matchesTable(table, name, email) {
  return table.some(
    (entry) =>
      (name && entry.names?.includes(name)) ||
      (email && entry.emails?.includes(email)) ||
      (email && entry.emailPatterns?.some((pattern) => pattern.test(email))),
  );
}

/**
 * The kind of one author record from its name and email alone.
 * @param {{name?: string|null, email?: string|null}} author
 * @returns {'human'|'bot'|'agent'}
 */
export function classifyAuthorKind({ name, email } = {}) {
  const n = lower(name);
  const e = lower(email);
  if (matchesTable(KNOWN_AGENTS, n, e)) return AUTHOR_KINDS.AGENT;
  if (BOT_NAME_SUFFIX.test(n) || matchesTable(KNOWN_BOTS, n, e)) return AUTHOR_KINDS.BOT;
  return AUTHOR_KINDS.HUMAN;
}

/** Union-find over author ids; the root of a set is always its lowest id. */
function createUnionFind(ids) {
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (id) => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(id) !== root) {
      const next = parent.get(id);
      parent.set(id, root);
      id = next;
    }
    return root;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (ra < rb) parent.set(rb, ra);
    else parent.set(ra, rb);
  };
  return { find, union };
}

function isRemapped(author) {
  if (!author.mailmapName || !author.mailmapEmail) return false;
  return author.mailmapName !== author.name || lower(author.mailmapEmail) !== lower(author.email);
}

function byMostCommits(a, b) {
  return (b.commitCount ?? 0) - (a.commitCount ?? 0) || a.id - b.id;
}

/**
 * Group author records into identities.
 *
 * @param {Array<{id: number, name: string, email: string, mailmapName?: string|null,
 *   mailmapEmail?: string|null, commitCount?: number}>} authors raw_author rows
 *   plus their commit counts.
 * @param {{aliases?: Array<{authorId: number, mergeWith?: number,
 *   kind?: 'human'|'bot'|'agent', standalone?: boolean}>}} [options]
 * @returns {Map<number, {authorId: number, identityId: number, kind: string,
 *   mergeRule: string, displayName: string}>} one entry per author, by id.
 */
export function resolveIdentities(authors, { aliases = [] } = {}) {
  const records = [...(authors ?? [])].sort((a, b) => a.id - b.id);
  const byId = new Map(records.map((a) => [a.id, a]));
  const validAliases = (aliases ?? []).filter((alias) => alias && byId.has(alias.authorId));
  const standalone = new Set(validAliases.filter((a) => a.standalone === true).map((a) => a.authorId));

  const uf = createUnionFind(records.map((a) => a.id));
  /** author id -> set of rules that linked it to another record */
  const linkedBy = new Map(records.map((a) => [a.id, new Set()]));

  const mergeBuckets = (rule, keysOf, accept = () => true) => {
    const buckets = new Map();
    for (const author of records) {
      if (standalone.has(author.id)) continue;
      for (const key of keysOf(author)) {
        if (!buckets.has(key)) buckets.set(key, []);
        buckets.get(key).push(author);
      }
    }
    for (const members of buckets.values()) {
      if (members.length < 2 || !accept(members)) continue;
      for (const member of members) {
        uf.union(members[0].id, member.id);
        linkedBy.get(member.id).add(rule);
      }
    }
  };

  // a. mailmap
  mergeBuckets(
    MERGE_RULES.MAILMAP,
    (a) => (a.mailmapName && a.mailmapEmail ? [`${a.mailmapName}\u0000${lower(a.mailmapEmail)}`] : []),
    (members) => members.some(isRemapped),
  );
  // b. email
  mergeBuckets(MERGE_RULES.EMAIL, (a) => (lower(a.email) ? [lower(a.email)] : []));
  // c. GitHub noreply id or login
  mergeBuckets(MERGE_RULES.NOREPLY, (a) => {
    const match = GITHUB_NOREPLY.exec(lower(a.email));
    if (!match) return [];
    const keys = [`login:${match[2]}`];
    if (match[1]) keys.push(`id:${match[1]}`);
    return keys;
  });
  // d. user alias
  for (const alias of validAliases) {
    if (alias.mergeWith == null || !byId.has(alias.mergeWith) || alias.mergeWith === alias.authorId) continue;
    uf.union(alias.authorId, alias.mergeWith);
    linkedBy.get(alias.authorId).add(MERGE_RULES.ALIAS);
    linkedBy.get(alias.mergeWith).add(MERGE_RULES.ALIAS);
  }

  const groups = new Map();
  for (const author of records) {
    const root = uf.find(author.id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(author);
  }

  const forcedKind = new Map();
  for (const alias of validAliases) {
    if (KIND_VALUES.has(alias.kind) && !forcedKind.has(alias.authorId)) forcedKind.set(alias.authorId, alias.kind);
  }

  const result = new Map();
  for (const [identityId, members] of groups) {
    const kinds = members.map((a) => classifyAuthorKind(a));
    let kind = kinds.includes(AUTHOR_KINDS.HUMAN)
      ? AUTHOR_KINDS.HUMAN
      : kinds.includes(AUTHOR_KINDS.AGENT)
        ? AUTHOR_KINDS.AGENT
        : AUTHOR_KINDS.BOT;
    const forced = members.find((a) => forcedKind.has(a.id)); // members are sorted by id
    if (forced) kind = forcedKind.get(forced.id);

    const remapped = members.filter(isRemapped).sort(byMostCommits);
    const displayName = remapped.length
      ? remapped[0].mailmapName
      : ([...members].sort(byMostCommits)[0].name ?? '');

    for (const member of members) {
      const rules = linkedBy.get(member.id);
      const mergeRule = members.length > 1 ? (RULE_ORDER.find((r) => rules.has(r)) ?? MERGE_RULES.NONE) : MERGE_RULES.NONE;
      result.set(member.id, { authorId: member.id, identityId, kind, mergeRule, displayName });
    }
  }
  return result;
}

function normaliseName(name) {
  return lower(name).split(/\s+/).filter(Boolean).join(' ');
}

/**
 * Same-name merge suggestions, never applied automatically (epic 46 §3.3):
 * groups of two or more human identities whose records share a multi-word
 * name, compared case-insensitively with whitespace collapsed.
 *
 * @param {Array<{id: number, name: string}>} authors
 * @param {Map<number, {identityId: number, kind: string}>} identities from resolveIdentities
 * @returns {Array<{name: string, identityIds: number[]}>} sorted by name
 */
export function suggestMerges(authors, identities) {
  const byName = new Map();
  for (const author of authors ?? []) {
    const identity = identities?.get(author.id);
    if (!identity || identity.kind !== AUTHOR_KINDS.HUMAN) continue;
    const name = normaliseName(author.name);
    if (!name.includes(' ')) continue;
    if (!byName.has(name)) byName.set(name, new Set());
    byName.get(name).add(identity.identityId);
  }
  const suggestions = [];
  const seen = new Set();
  for (const [name, ids] of [...byName].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (ids.size < 2) continue;
    const identityIds = [...ids].sort((a, b) => a - b);
    const key = identityIds.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push({ name, identityIds });
  }
  return suggestions;
}
