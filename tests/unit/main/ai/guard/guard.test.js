// GUARD-001: the deterministic outbound guard (FR-071, FR-072).
// Pure function: payload text + guard settings -> findings and a decision.
// Secret rules come from the Epic 9 shared module; PII patterns validate
// checksums; the deny-list flags terms and paths; redaction merges spans.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  runGuard,
  redactText,
  GUARD_CHECKS,
  GUARD_ACTIONS,
  DEFAULT_GUARD_ACTIONS,
  DECISIONS,
} from '../../../../../src/main/ai/guard/guard.js';
import { detectPii, luhnValid, saIdValid } from '../../../../../src/main/ai/guard/piiRules.js';
import { detectDenyList } from '../../../../../src/main/ai/guard/denyList.js';
import * as cases from '../../../../fixtures/secrets/secretCases.js';

const ROOT = path.resolve(import.meta.dirname, '../../../../..');

// Settings with every check off except the ones given.
const only = (actions, extra = {}) => ({
  actions: { secrets: 'off', pii: 'off', denyList: 'off', ...actions },
  ...extra,
});

const spanText = (text, f) => text.slice(f.span.start, f.span.end);

// --- fixtures ---------------------------------------------------------------
const VALID_VISA = '4111 1111 1111 1111';
const INVALID_VISA = '4111 1111 1111 1112';
const VALID_MASTERCARD = '5555-5555-5555-4444';
const INVALID_MASTERCARD = '5555-5555-5555-4445';
const VALID_SA_ID = '8001015009087'; // YYMMDD 800101, Luhn-valid
const INVALID_SA_ID = '8001015009088'; // same, wrong check digit
const BAD_DATE_SA_ID = '8013015009084'; // month 13, Luhn-valid

describe('guard: module and result shape', () => {
  it('lives under src/main/ai/guard/ and exports the check, action and decision vocabularies', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/main/ai/guard/guard.js'))).toBe(true);
    expect(GUARD_CHECKS).toEqual(['secrets', 'pii', 'denyList']);
    expect(GUARD_ACTIONS).toEqual(['off', 'warn', 'redact', 'block']);
    expect(DECISIONS).toEqual(['send', 'redact', 'warn', 'block']);
  });

  it('returns findings {tier, rule, action, span:{start,end}, excerpt} and a decision', () => {
    const text = `Contact me at jane.doe@example.com about ${cases.AWS_ACCESS_KEY}`;
    const result = runGuard(text);
    expect(DECISIONS).toContain(result.decision);
    expect(typeof result.reason).toBe('string');
    expect(result.findings.length).toBeGreaterThanOrEqual(2);
    for (const f of result.findings) {
      expect(Object.keys(f).sort()).toEqual(expect.arrayContaining(['action', 'excerpt', 'rule', 'span', 'tier']));
      expect(['secret', 'pii', 'denyList']).toContain(f.tier);
      expect(typeof f.rule).toBe('string');
      expect(GUARD_ACTIONS).toContain(f.action);
      expect(Number.isInteger(f.span.start)).toBe(true);
      expect(f.span.end).toBeGreaterThan(f.span.start);
      expect(typeof f.excerpt).toBe('string');
    }
    // Findings come back in text order.
    const starts = result.findings.map((f) => f.span.start);
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
  });

  it('a clean payload is sent unchanged', () => {
    const text = 'function add(a, b) { return a + b; }';
    const result = runGuard(text);
    expect(result.findings).toEqual([]);
    expect(result.decision).toBe('send');
    expect(result.redactedText).toBe(text);
    expect(result.reason).toMatch(/no findings|nothing/i);
  });

  it('treats empty or non-string payloads as clean', () => {
    expect(runGuard('').decision).toBe('send');
    expect(runGuard(undefined).findings).toEqual([]);
  });
});

describe('guard: secret check (shared Epic 9 module)', () => {
  it('detects a planted fake secret with an exact span and a masked excerpt', () => {
    const text = `const cfg = {\n  aws: "${cases.AWS_ACCESS_KEY}",\n};`;
    const { findings } = runGuard(text, only({ secrets: 'redact' }));
    expect(findings).toHaveLength(1);
    const [f] = findings;
    expect(f.tier).toBe('secret');
    expect(f.rule).toBe('aws-access-key-id');
    expect(f.action).toBe('redact');
    expect(spanText(text, f)).toBe(cases.AWS_ACCESS_KEY);
    // The excerpt never carries the full secret.
    expect(f.excerpt).not.toContain(cases.AWS_ACCESS_KEY);
    expect(f.excerpt).toBe('AKIA************WXYZ');
  });

  it('detects a multi-line private key block as one span', () => {
    const text = `key:\n${cases.PEM_RSA}\nend`;
    const { findings } = runGuard(text, only({ secrets: 'redact' }));
    expect(findings).toHaveLength(1);
    expect(spanText(text, findings[0])).toBe(cases.PEM_RSA);
  });

  it('reuses src/shared/secretRules.js rather than its own rules', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/main/ai/guard/guard.js'), 'utf8');
    expect(src).toMatch(/from\s+['"][./]+\/shared\/secretRules\.js['"]/);
  });
});

describe('guard: PII check', () => {
  const rulesIn = (text) => detectPii(text).map((f) => f.rule);

  it('detects email addresses', () => {
    const text = 'mail jane.doe+test@mail.example.co.za now';
    const [f] = detectPii(text);
    expect(f.rule).toBe('email');
    expect(text.slice(f.start, f.end)).toBe('jane.doe+test@mail.example.co.za');
  });

  it('detects phone numbers in international and local formats', () => {
    for (const phone of ['+27 82 555 1234', '+1 (415) 555-0123', '(021) 555-1234', '+442071838750']) {
      const text = `call ${phone} today`;
      const found = detectPii(text).filter((f) => f.rule === 'phone');
      expect(found, phone).toHaveLength(1);
      expect(text.slice(found[0].start, found[0].end)).toBe(phone);
    }
  });

  it('detects IPv4 addresses with valid octets only', () => {
    const text = 'host 192.168.10.254 and 10.0.0.1 but not 999.1.1.1';
    const ips = detectPii(text).filter((f) => f.rule === 'ipv4').map((f) => text.slice(f.start, f.end));
    expect(ips).toEqual(['192.168.10.254', '10.0.0.1']);
  });

  it('detects IPv6 addresses, full and compressed', () => {
    const text = 'v6 2001:0db8:85a3:0000:0000:8a2e:0370:7334 and fe80::1ff:fe23:4567:890a here';
    const ips = detectPii(text).filter((f) => f.rule === 'ipv6').map((f) => text.slice(f.start, f.end));
    expect(ips).toEqual(['2001:0db8:85a3:0000:0000:8a2e:0370:7334', 'fe80::1ff:fe23:4567:890a']);
  });

  it('does not treat C++ scopes or clock times as IPv6', () => {
    expect(rulesIn('std::vector<int> at 12:30:45')).not.toContain('ipv6');
  });

  it('flags Luhn-valid card numbers', () => {
    expect(luhnValid('4111111111111111')).toBe(true);
    for (const card of [VALID_VISA, VALID_MASTERCARD, '378282246310005']) {
      const text = `card: ${card}.`;
      const found = detectPii(text).filter((f) => f.rule === 'card');
      expect(found, card).toHaveLength(1);
      expect(text.slice(found[0].start, found[0].end)).toBe(card);
    }
  });

  it('does NOT flag card numbers failing the Luhn checksum', () => {
    expect(luhnValid('4111111111111112')).toBe(false);
    for (const card of [INVALID_VISA, INVALID_MASTERCARD]) {
      expect(rulesIn(`card: ${card}.`), card).not.toContain('card');
    }
  });

  it('flags a South African ID number with a valid date and checksum', () => {
    expect(saIdValid(VALID_SA_ID)).toBe(true);
    const text = `ID ${VALID_SA_ID} on file`;
    const found = detectPii(text);
    expect(found.map((f) => f.rule)).toEqual(['national-id-za']);
    expect(text.slice(found[0].start, found[0].end)).toBe(VALID_SA_ID);
  });

  it('does NOT flag national IDs failing the checksum or the date check', () => {
    expect(saIdValid(INVALID_SA_ID)).toBe(false);
    expect(saIdValid(BAD_DATE_SA_ID)).toBe(false);
    expect(rulesIn(`ID ${INVALID_SA_ID}`)).not.toContain('national-id-za');
    expect(rulesIn(`ID ${BAD_DATE_SA_ID}`)).not.toContain('national-id-za');
  });

  it('runGuard reports PII with tier "pii" and the configured action', () => {
    const text = `card ${VALID_VISA}`;
    const { findings } = runGuard(text, only({ pii: 'warn' }));
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ tier: 'pii', rule: 'card', action: 'warn' });
    expect(spanText(text, findings[0])).toBe(VALID_VISA);
  });
});

describe('guard: deny-list check', () => {
  it('flags user-defined terms case-insensitively', () => {
    const text = 'The Project NIGHTOWL rollout and nightowl docs';
    const found = detectDenyList(text, { terms: ['NightOwl'] });
    expect(found.map((f) => text.slice(f.start, f.end))).toEqual(['NIGHTOWL', 'nightowl']);
    expect(found.every((f) => f.rule === 'term')).toBe(true);
  });

  it('flags a deny-listed path wherever a path-like occurrence matches it', () => {
    const deny = { paths: ['internal/billing'] };
    const text = [
      'see internal/billing/invoice.js',
      'and C:\\repo\\Internal\\Billing\\tax.js',
      'and ./internal/billing',
      'but not internal/billingsystem/x.js or internal billing',
    ].join('\n');
    const found = detectDenyList(text, deny).map((f) => text.slice(f.start, f.end));
    expect(found).toEqual(['internal/billing/invoice.js', 'C:\\repo\\Internal\\Billing\\tax.js', './internal/billing']);
  });

  it('supports * and ** wildcards in deny-listed paths', () => {
    const text = 'files config/prod.env and config/dev.env and secrets/a/b/key.pem';
    const found = detectDenyList(text, { paths: ['config/prod.*', 'secrets/**/*.pem'] }).map((f) =>
      text.slice(f.start, f.end),
    );
    expect(found).toEqual(['config/prod.env', 'secrets/a/b/key.pem']);
  });

  it('runGuard reports deny-list findings with tier "denyList"', () => {
    const text = 'look at src/secret/keys.js';
    const { findings, decision } = runGuard(text, { denyPaths: ['src/secret'] });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ tier: 'denyList', rule: 'path', action: 'block' });
    expect(decision).toBe('block');
  });
});

describe('guard: per-check actions', () => {
  it('defaults: secrets=redact, PII=warn, deny-list=block', () => {
    expect(DEFAULT_GUARD_ACTIONS).toEqual({ secrets: 'redact', pii: 'warn', denyList: 'block' });
    const text = `${cases.GITHUB_PAT} jane@example.com ProjectX`;
    const { findings } = runGuard(text, { denyTerms: ['projectx'] });
    const byTier = Object.fromEntries(findings.map((f) => [f.tier, f.action]));
    expect(byTier).toEqual({ secret: 'redact', pii: 'warn', denyList: 'block' });
  });

  it("'off' produces no findings for that check", () => {
    const text = `${cases.GITHUB_PAT} jane@example.com ProjectX`;
    const base = { denyTerms: ['projectx'] };
    const tiers = (actions) => runGuard(text, { ...base, actions }).findings.map((f) => f.tier);
    expect(tiers({ secrets: 'off' })).not.toContain('secret');
    expect(tiers({ pii: 'off' })).not.toContain('pii');
    expect(tiers({ denyList: 'off' })).not.toContain('denyList');
    expect(tiers({ secrets: 'off', pii: 'off', denyList: 'off' })).toEqual([]);
  });

  it('falls back to the default for an unknown action value', () => {
    const { findings } = runGuard('jane@example.com', { actions: { pii: 'shout' } });
    expect(findings[0].action).toBe('warn');
  });
});

describe('guard: redaction', () => {
  it('replaces each flagged span with a typed placeholder', () => {
    const text = `key=${cases.AWS_ACCESS_KEY} mail jane@example.com card ${VALID_VISA}`;
    const result = runGuard(text, only({ secrets: 'redact', pii: 'redact' }));
    expect(result.decision).toBe('redact');
    expect(result.redactedText).toBe('key=[REDACTED:secret] mail [REDACTED:email] card [REDACTED:card]');
  });

  it('never leaves a partial secret behind', () => {
    const text = `token: ${cases.GITHUB_PAT}\n${cases.PEM_RSA}\nurl ${cases.SLACK_WEBHOOK}`;
    const { redactedText } = runGuard(text, only({ secrets: 'redact' }));
    for (const secret of [cases.GITHUB_PAT, cases.SLACK_WEBHOOK_PATH]) {
      expect(redactedText).not.toContain(secret);
      // No 8-char run of the secret survives either.
      for (let i = 0; i + 8 <= secret.length; i += 4) expect(redactedText).not.toContain(secret.slice(i, i + 8));
    }
    expect(redactedText).not.toContain(cases.PEM_BODY.split('\n')[0]);
    expect(redactedText.match(/\[REDACTED:secret\]/g)).toHaveLength(3);
  });

  it('merges overlapping and touching spans into one placeholder', () => {
    const text = 'abc SECRETVALUE xyz';
    const out = redactText(text, [
      { tier: 'secret', rule: 'x', span: { start: 4, end: 10 } },
      { tier: 'pii', rule: 'email', span: { start: 8, end: 15 } },
      { tier: 'denyList', rule: 'term', span: { start: 15, end: 16 } },
    ]);
    expect(out).toBe('abc [REDACTED:secret]xyz');
  });

  it('merges a deny-listed term overlapping a secret without leaking either', () => {
    const text = `x ${cases.STRIPE_SECRET} y`;
    const result = runGuard(text, only({ secrets: 'redact', denyList: 'redact' }, { denyTerms: ['FakeKey'] }));
    expect(result.redactedText).toBe('x [REDACTED:secret] y');
  });

  it('redactedText redacts only redact-action spans; allRedactedText redacts every finding', () => {
    const text = `${cases.AWS_ACCESS_KEY} jane@example.com`;
    const result = runGuard(text); // secrets=redact, pii=warn
    expect(result.redactedText).toBe('[REDACTED:secret] jane@example.com');
    expect(result.allRedactedText).toBe('[REDACTED:secret] [REDACTED:email]');
  });
});

describe('guard: decision precedence and reason', () => {
  const text = `${cases.AWS_ACCESS_KEY} jane@example.com ProjectX`;
  const deny = { denyTerms: ['projectx'] };

  it('block wins over warn and redact', () => {
    const r = runGuard(text, { ...deny, actions: { secrets: 'redact', pii: 'warn', denyList: 'block' } });
    expect(r.decision).toBe('block');
    expect(r.reason).toMatch(/block/i);
    expect(r.reason).toMatch(/deny-list/i);
  });

  it('warn wins over redact', () => {
    const r = runGuard(text, { ...deny, actions: { secrets: 'redact', pii: 'warn', denyList: 'off' } });
    expect(r.decision).toBe('warn');
    expect(r.reason).toMatch(/PII/);
    expect(r.reason).toMatch(/1 email/);
  });

  it('redact when only redact-action findings exist', () => {
    const r = runGuard(text, { ...deny, actions: { secrets: 'redact', pii: 'off', denyList: 'off' } });
    expect(r.decision).toBe('redact');
    expect(r.reason).toMatch(/redact/i);
    expect(r.reason).toMatch(/secret/i);
  });

  it('send when every check is off', () => {
    const r = runGuard(text, { ...deny, actions: { secrets: 'off', pii: 'off', denyList: 'off' } });
    expect(r.decision).toBe('send');
  });
});
