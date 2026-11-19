// View model for the guard warn / approve dialog (epic 11 GUARD-007, FR-069,
// FR-072). Pure functions over main's GUARD_DECISION_EVENT request (see
// src/shared/ipcChannels.js): each flagged span in context with its rule, the
// Send redacted / Send anyway / Cancel choices and, with "ask before each
// request", the exact payload. The dialog (components/shell/GuardDecisionDialog.vue)
// renders this; the choice goes back over GUARD_DECISION_RESPOND.
import { SECRET_RULES } from '../../shared/secretRules.js';

/** The answers main accepts, in button order. */
export const GUARD_CHOICES = Object.freeze(['send_redacted', 'send_anyway', 'cancel']);

const CHOICE_META = Object.freeze({
  send_redacted: { label: 'Send redacted', variant: 'primary', icon: 'shield-check-outline' },
  send_anyway: { label: 'Send anyway', variant: 'secondary', icon: 'send-outline' },
  cancel: { label: 'Cancel', variant: 'ghost', icon: 'close' },
});

const TIER_LABELS = Object.freeze({ secret: 'Secret', pii: 'Personal data', denyList: 'Deny-list' });

const RULE_LABELS = Object.freeze({
  pii: { email: 'Email address', phone: 'Phone number', ipv4: 'IP address', ipv6: 'IP address', card: 'Card number', 'national-id-za': 'National ID number' },
  denyList: { term: 'Deny-listed term', path: 'Deny-listed path' },
  secret: Object.fromEntries(SECRET_RULES.map((r) => [r.id, r.title])),
});

const ACTION_LABELS = Object.freeze({ warn: 'Warn', redact: 'Redact', block: 'Block', off: 'Off' });

const PROVIDER_NAMES = Object.freeze({ openrouter: 'OpenRouter', anthropic: 'Anthropic (Direct API)', openai: 'OpenAI (Direct API)', ollama: 'a remote Ollama server' });

const str = (v) => (typeof v === 'string' ? v : '');
const toMessages = (list) => (Array.isArray(list) ? list.filter((m) => m && typeof m === 'object').map((m) => ({ role: str(m.role) || 'user', content: str(m.content) })) : []);

/** True for a decision request (not the 'closed' follow-up). */
export const isDecisionRequest = (ev) => ev?.type === 'request' && typeof ev.requestId === 'string' && ev.requestId !== '';

/** The rule's readable name, or its raw id. */
export function findingRuleLabel(finding) {
  const rule = str(finding?.rule);
  return RULE_LABELS[finding?.tier]?.[rule] ?? rule;
}

/** The payload as one text, the way the dialog shows it. */
export const payloadText = (messages) => toMessages(messages).map((m) => `[${m.role}]\n${m.content}`).join('\n\n');

const utf8Bytes = (text) => new TextEncoder().encode(text).length;

/**
 * The dialog's view of one decision request.
 * @param {object} request  a GUARD_DECISION_EVENT { type: 'request', ... }
 */
export function guardDialogView(request) {
  const findings = (Array.isArray(request?.findings) ? request.findings : []).map((f, i) => {
    const ctx = f?.context && typeof f.context === 'object' ? f.context : {};
    return {
      key: `f${i}`,
      tier: str(f?.tier),
      tierLabel: TIER_LABELS[f?.tier] ?? (str(f?.tier) || 'Finding'),
      rule: str(f?.rule),
      ruleLabel: findingRuleLabel(f),
      action: str(f?.action),
      actionLabel: ACTION_LABELS[f?.action] ?? str(f?.action),
      before: str(ctx.before),
      match: str(ctx.match) || str(f?.excerpt),
      after: str(ctx.after),
    };
  });
  const allowed = Array.isArray(request?.choices) ? request.choices.filter((c) => GUARD_CHOICES.includes(c)) : [];
  const choices = (allowed.length ? GUARD_CHOICES.filter((c) => allowed.includes(c)) : [...GUARD_CHOICES]).map((choice) => ({ choice, ...CHOICE_META[choice] }));
  const askBefore = request?.askBeforeEachRequest === true;
  const payloadMessages = askBefore ? toMessages(request?.payload) : [];
  const showPayload = askBefore && Array.isArray(request?.payload);
  const provider = str(request?.provider);
  const model = str(request?.model);
  const warned = findings.length > 0;
  return {
    requestId: str(request?.requestId),
    tone: 'warning',
    title: warned ? 'Flagged content in this request' : 'Approve this request',
    intro: warned
      ? 'The outbound guard flagged the spans below. Choose what to send.'
      : 'You asked to see exactly what will be sent and approve each request.',
    reason: str(request?.reason),
    destination: `${PROVIDER_NAMES[provider] ?? (provider || 'the remote provider')}${model ? ` · ${model}` : ''}`,
    findings,
    findingCount: findings.length,
    showPayload,
    payload: payloadMessages.map((m, i) => ({ key: `p${i}`, ...m })),
    payloadBytes: showPayload ? utf8Bytes(payloadText(payloadMessages)) : 0,
    choices,
  };
}
