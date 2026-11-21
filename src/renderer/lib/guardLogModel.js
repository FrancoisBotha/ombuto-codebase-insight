// View-model helpers for the "What was sent" Settings section and the Ask
// screen's "What was sent" link (epic 11 FR-074, GUARD-008). Pure functions
// only; components/settings/WhatWasSentSection.vue and views/AskView.vue use
// them. Entries come from the data seam (fetchGuardLog / fetchGuardLogEntry):
// see src/main/ai/guard/guardLog.js for their shape.

const PROVIDER_LABELS = Object.freeze({
  openrouter: 'OpenRouter',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  // A loopback Ollama is local and never logged; a logged one is remote (NFR-017 lifted).
  ollama: 'Ollama (remote)',
  'cli:claude': 'Claude CLI',
  'cli:codex': 'Codex CLI',
  'cli:gemini': 'Gemini CLI',
});

const KIND_LABELS = Object.freeze({ ask: 'Ask', explain: 'Explain', summary: 'Summary' });

// the guard log action column (docs/Data Model/Schema.ddl).
const ACTIONS = Object.freeze({
  sent: { label: 'Sent', tone: 'green' },
  redacted: { label: 'Redacted', tone: 'blue' },
  warned_sent: { label: 'Warned · sent', tone: 'yellow' },
  blocked: { label: 'Blocked', tone: 'red' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'red' },
  // Epic 13 (FR-084, FR-086).
  failed_closed: {
    label: 'Failed closed',
    tone: 'red',
    title: 'Blocked because the local-LLM check could not run (the local model was unavailable). Nothing was sent.',
  },
  bypassed: {
    label: 'Bypassed',
    tone: 'orange',
    title: 'Guard bypassed: the CLI was allowed to read the repo directly with read-only tools, so the outbound guard did not check it.',
  },
});

// A finding's own action (the per-check setting that applied to it).
const FINDING_ACTIONS = Object.freeze({ off: 'Off', warn: 'Warned', redact: 'Redacted', block: 'Blocked' });

const TIERS = Object.freeze([
  ['secret', 'secret', 'Secret'],
  ['pii', 'PII', 'PII'],
  ['denyList', 'deny-list', 'Deny-list'],
  ['llm', 'local-LLM', 'Local LLM'],
]);
const TIER_TITLES = Object.fromEntries(TIERS.map(([t, , title]) => [t, title]));

// The local-LLM guard tier's rules (src/main/ai/guard/llmGuard.js LLM_GUARD_RULES, epic 13 FR-085).
const LLM_RULES = Object.freeze({
  credential: 'Credential',
  personal_data: 'Personal data',
  confidential: 'Confidential',
  internal_infrastructure: 'Internal infrastructure',
  other: 'Other',
});

const ruleLabel = (f) => (f?.tier === 'llm' && LLM_RULES[f?.rule]) || String(f?.rule ?? DASH);

const DASH = '—';

/** The detail card's note when "Keep full sent text" was off for the request. */
export const NOT_KEPT_NOTE = 'The full sent text was not kept for this request. Turn on "Keep full sent text" in the guard settings to keep it for future requests.';

export const providerLabel = (p) => PROVIDER_LABELS[p] ?? String(p ?? DASH);
export const kindLabel = (k) => KIND_LABELS[k] ?? String(k ?? DASH);

/** "812 B", "2.0 KB", "3.4 MB". */
export function formatBytes(n) {
  if (!Number.isFinite(n) || n < 0) return DASH;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

const pad = (n) => String(n).padStart(2, '0');

/** A guard log created_at (unix seconds) as local "YYYY-MM-DD HH:MM". */
export function formatLogTime(seconds) {
  if (!Number.isFinite(seconds)) return DASH;
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** { label, tone, title? } of a guard log action; tone is an OmBadge tone, title (when set) explains it. */
export const actionInfo = (action) => ACTIONS[action] ?? { label: String(action ?? DASH), tone: 'neutral' };

/** Finding counts per tier: { total, text: "2 secret · 1 PII" | "None", items }. */
export function findingCounts(byTier) {
  const items = TIERS
    .map(([tier, label]) => ({ tier, label, n: Number(byTier?.[tier]) || 0 }))
    .filter((i) => i.n > 0);
  const total = items.reduce((s, i) => s + i.n, 0);
  return { total, text: items.length ? items.map((i) => `${i.n} ${i.label}`).join(' · ') : 'None', items };
}

const newestFirst = (a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || (b.id ?? 0) - (a.id ?? 0);

/** Table rows for a guard log page, newest first. */
export function guardLogRows(page, selectedId = null) {
  const entries = Array.isArray(page?.entries) ? [...page.entries].sort(newestFirst) : [];
  return entries.map((e) => {
    const a = actionInfo(e.action);
    return {
      id: e.id,
      time: formatLogTime(e.createdAt),
      provider: providerLabel(e.provider),
      model: e.model || DASH,
      kind: kindLabel(e.requestKind),
      bytes: formatBytes(e.payloadBytes),
      action: a.label,
      actionTone: a.tone,
      actionTitle: a.title ?? '',
      findings: findingCounts(e.findingsByTier).text,
      selected: selectedId !== null && e.id === selectedId,
    };
  });
}

/** True when no remote request has been logged (or the log could not be read). */
export const guardLogEmpty = (page) => !Array.isArray(page?.entries) || page.entries.length === 0;

const spanText = (span) =>
  Number.isFinite(span?.start) && Number.isFinite(span?.end) ? `chars ${span.start}–${span.end}` : '';

/** The detail card for one entry (fetchGuardLogEntry), or null. */
export function guardLogDetail(entry) {
  if (!entry) return null;
  const a = actionInfo(entry.action);
  const findings = (Array.isArray(entry.findings) ? entry.findings : []).map((f, i) => ({
    key: `${i}:${f?.rule ?? ''}`,
    tier: TIER_TITLES[f?.tier] ?? String(f?.tier ?? DASH),
    rule: ruleLabel(f),
    action: FINDING_ACTIONS[f?.action] ?? String(f?.action ?? DASH),
    span: spanText(f?.span),
    message: f?.message ? String(f.message) : '',
  }));
  const hasSentText = typeof entry.sentText === 'string';
  return {
    id: entry.id,
    time: formatLogTime(entry.createdAt),
    provider: providerLabel(entry.provider),
    model: entry.model || DASH,
    kind: kindLabel(entry.requestKind),
    hash: entry.payloadSha256 ?? '',
    bytes: formatBytes(entry.payloadBytes),
    action: a.label,
    actionTone: a.tone,
    actionTitle: a.title ?? '',
    findings,
    noFindings: findings.length === 0,
    hasSentText,
    sentText: hasSentText ? entry.sentText : '',
    note: hasSentText ? '' : NOT_KEPT_NOTE,
  };
}

/** The guard log id behind a finished Ask answer: a positive id for remote answers, null for local ones. */
export function answerGuardLogId(message) {
  if (message?.kind !== 'ai' || message.status !== 'done') return null;
  const id = message.guardLogId;
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}
