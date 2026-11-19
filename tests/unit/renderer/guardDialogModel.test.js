// GUARD-007 (epic 11 FR-069, FR-072): the view model behind the guard
// warn / approve dialog. Each flagged span is listed in context with its rule,
// the choices are Send redacted / Send anyway / Cancel, and with "ask before
// each request" the exact payload is shown.
import { describe, it, expect } from 'vitest';
import {
  GUARD_CHOICES, guardDialogView, findingRuleLabel, isDecisionRequest, payloadText,
} from '../../../src/renderer/lib/guardDialogModel.js';

const request = (over = {}) => ({
  type: 'request',
  requestId: 'guard-1',
  askRequestId: 'r1',
  provider: 'openrouter',
  model: 'anthropic/claude-sonnet',
  requestKind: 'ask',
  decision: 'warn',
  reason: 'Personal data found: email.',
  askBeforeEachRequest: false,
  findings: [
    { tier: 'pii', rule: 'email', action: 'warn', message: 1, span: { start: 10, end: 27 }, excerpt: 'alice@example.com', context: { before: 'contact: ', match: 'alice@example.com', after: ' for access' } },
    { tier: 'secret', rule: 'aws-access-key-id', action: 'redact', message: 1, span: { start: 40, end: 60 }, excerpt: 'AKIA************', context: { before: 'key = ', match: 'AKIA************', after: '\n' } },
    { tier: 'denyList', rule: 'term', action: 'warn', message: 1, span: { start: 70, end: 78 }, excerpt: 'Project X', context: { before: 'codename ', match: 'Project X', after: '' } },
  ],
  redactedPreview: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'contact: [REDACTED:email]' }],
  payload: null,
  choices: ['send_redacted', 'send_anyway', 'cancel'],
  timeoutMs: 300000,
  ...over,
});

describe('guard dialog model (GUARD-007)', () => {
  it('recognises decision requests only', () => {
    expect(isDecisionRequest(request())).toBe(true);
    expect(isDecisionRequest({ type: 'closed', requestId: 'guard-1', choice: 'cancel' })).toBe(false);
    expect(isDecisionRequest({ type: 'request' })).toBe(false);
    expect(isDecisionRequest(null)).toBe(false);
  });

  it('uses the warning tone and offers Send redacted / Send anyway / Cancel', () => {
    const v = guardDialogView(request());
    expect(v.tone).toBe('warning');
    expect(v.choices.map((c) => c.choice)).toEqual(['send_redacted', 'send_anyway', 'cancel']);
    expect(v.choices.map((c) => c.label)).toEqual(['Send redacted', 'Send anyway', 'Cancel']);
    expect(GUARD_CHOICES).toEqual(['send_redacted', 'send_anyway', 'cancel']);
    expect(v.reason).toBe('Personal data found: email.');
    expect(v.destination).toMatch(/OpenRouter/);
  });

  it('lists every flagged span in context with its rule', () => {
    const v = guardDialogView(request());
    expect(v.findings).toHaveLength(3);
    expect(v.findings[0]).toMatchObject({ before: 'contact: ', match: 'alice@example.com', after: ' for access', tierLabel: 'Personal data', ruleLabel: 'Email address', action: 'warn' });
    expect(v.findings[1]).toMatchObject({ match: 'AKIA************', tierLabel: 'Secret' });
    expect(v.findings[1].ruleLabel).toMatch(/AWS/);
    expect(v.findings[2]).toMatchObject({ match: 'Project X', tierLabel: 'Deny-list', ruleLabel: 'Deny-listed term' });
    expect(new Set(v.findings.map((f) => f.key)).size).toBe(3);
    expect(v.findingCount).toBe(3);
  });

  it('labels rules, falling back to the raw rule id', () => {
    expect(findingRuleLabel({ tier: 'pii', rule: 'card' })).toBe('Card number');
    expect(findingRuleLabel({ tier: 'pii', rule: 'ipv4' })).toBe('IP address');
    expect(findingRuleLabel({ tier: 'denyList', rule: 'path' })).toBe('Deny-listed path');
    expect(findingRuleLabel({ tier: 'secret', rule: 'something-new' })).toBe('something-new');
  });

  it('does not show the payload without "ask before each request"', () => {
    const v = guardDialogView(request());
    expect(v.showPayload).toBe(false);
    expect(v.payload).toEqual([]);
  });

  it('shows the exact payload with "ask before each request"', () => {
    const payload = [{ role: 'system', content: 'You answer questions…' }, { role: 'user', content: 'Snippets:\n[1] src/a.js\nWhere is auth?' }];
    const v = guardDialogView(request({ askBeforeEachRequest: true, decision: 'send', findings: [], payload }));
    expect(v.showPayload).toBe(true);
    expect(v.payload).toEqual([
      { key: 'p0', role: 'system', content: 'You answer questions…' },
      { key: 'p1', role: 'user', content: 'Snippets:\n[1] src/a.js\nWhere is auth?' },
    ]);
    expect(v.payloadBytes).toBe(new TextEncoder().encode(payloadText(payload)).length);
    // Nothing flagged: an approval, not a warning list.
    expect(v.findings).toEqual([]);
    expect(v.title).toMatch(/approve/i);
  });

  it('titles a warning differently from a plain approval', () => {
    expect(guardDialogView(request()).title).toMatch(/flagged/i);
  });

  it('only offers the choices main allows', () => {
    const v = guardDialogView(request({ choices: ['send_anyway', 'cancel'] }));
    expect(v.choices.map((c) => c.choice)).toEqual(['send_anyway', 'cancel']);
  });

  it('copes with a malformed request', () => {
    const v = guardDialogView({ type: 'request', requestId: 'g', findings: 'nope', payload: 'x' });
    expect(v.findings).toEqual([]);
    expect(v.choices.map((c) => c.choice)).toEqual(['send_redacted', 'send_anyway', 'cancel']);
    expect(v.showPayload).toBe(false);
  });
});
