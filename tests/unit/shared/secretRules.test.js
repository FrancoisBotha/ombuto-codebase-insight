// Shared secret-rules module (SECRT-001, FR-056, NFR-015).
// Pure detection: provider regexes + a generic high-entropy rule, with
// masking so the full secret value never leaves the module.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  detect,
  isPublicClientKey,
  maskSecret,
  shannonEntropy,
  SECRET_RULES,
} from '../../../src/shared/secretRules.js';
import * as cases from '../../fixtures/secrets/secretCases.js';

const { SECRET_CASES } = cases;
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const fixtures = path.join(root, 'tests/fixtures');

// Offset of a 1-based (line, column) position in text.
function offsetOf(text, line, column) {
  const lines = text.split('\n');
  let off = 0;
  for (let i = 0; i < line - 1; i++) off += lines[i].length + 1;
  return off + column - 1;
}

function listFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? listFiles(p) : [p];
  });
}

describe('secretRules: finding shape', () => {
  it('returns findings with ruleId, line, column span, masked preview, entropy and severity', () => {
    const text = `line one\nAWS_ACCESS_KEY_ID=${cases.AWS_ACCESS_KEY}\n`;
    const findings = detect(text);
    expect(findings).toHaveLength(1);
    const f = findings[0];
    expect(f.ruleId).toBe('aws-access-key-id');
    expect(f.line).toBe(2);
    expect(f.column).toBe(19);
    expect(f.endLine).toBe(2);
    expect(f.endColumn).toBe(19 + cases.AWS_ACCESS_KEY.length);
    expect(f.maskedPreview).toBe('AKIA************WXYZ');
    expect(typeof f.entropy).toBe('number');
    expect(f.entropy).toBeGreaterThan(0);
    expect(f.severity).toBe('provider');
  });

  it('classes generic hits as entropy severity', () => {
    const [f] = detect(`api_key = "${cases.GENERIC_API_KEY}"`);
    expect(f.ruleId).toBe('generic-high-entropy');
    expect(f.severity).toBe('entropy');
  });

  it('returns an empty array for empty or non-string input', () => {
    expect(detect('')).toEqual([]);
    expect(detect(null)).toEqual([]);
    expect(detect(undefined)).toEqual([]);
  });

  it('reports findings in text order and handles CRLF line endings', () => {
    const text = `a=1\r\nGITHUB_TOKEN=${cases.GITHUB_PAT}\r\nSTRIPE=${cases.STRIPE_SECRET}\r\n`;
    const findings = detect(text);
    expect(findings.map((f) => f.ruleId)).toEqual(['github-token', 'stripe-key']);
    expect(findings.map((f) => f.line)).toEqual([2, 3]);
    expect(findings[1].column).toBe('STRIPE='.length + 1);
  });

  it('does not double-report a provider secret as a generic entropy hit', () => {
    const findings = detect(`api_key = "${cases.GITHUB_PAT}"`);
    expect(findings.map((f) => f.ruleId)).toEqual(['github-token']);
  });
});

describe('secretRules: rule catalogue', () => {
  it('covers every required provider plus the generic entropy rule', () => {
    const ids = SECRET_RULES.map((r) => r.id);
    for (const id of [
      'aws-access-key-id',
      'aws-secret-access-key',
      'gcp-service-account-key',
      'gcp-api-key',
      'azure-storage-connection-string',
      'azure-shared-access-key',
      'github-token',
      'slack-token',
      'slack-webhook',
      'stripe-key',
      'private-key',
      'jwt',
      'database-connection-string',
      'generic-high-entropy',
    ]) {
      expect(ids).toContain(id);
    }
    for (const r of SECRET_RULES) {
      expect(['provider', 'entropy']).toContain(r.severity);
      expect(typeof r.title).toBe('string');
    }
    expect(SECRET_RULES.find((r) => r.id === 'generic-high-entropy').severity).toBe('entropy');
  });

  it('has positive and negative fixtures for every rule', () => {
    const covered = new Set(SECRET_CASES.map((c) => c.ruleId));
    for (const r of SECRET_RULES) {
      expect(covered.has(r.id), `fixtures for ${r.id}`).toBe(true);
    }
    for (const c of SECRET_CASES) {
      expect(c.positive.length).toBeGreaterThan(0);
      expect(c.negative.length).toBeGreaterThan(0);
    }
  });
});

describe.each(SECRET_CASES)('rule $ruleId', ({ ruleId, positive, negative }) => {
  it.each(positive.map((p, i) => [i, p]))('positive fixture #%i is detected with the right span', (_i, p) => {
    const hits = detect(p.text).filter((f) => f.ruleId === ruleId);
    expect(hits).toHaveLength(1);
    const f = hits[0];
    const start = offsetOf(p.text, f.line, f.column);
    const end = offsetOf(p.text, f.endLine, f.endColumn);
    expect(p.text.slice(start, end)).toBe(p.secret);
  });

  it.each(negative.map((n, i) => [i, n]))('negative fixture #%i is not detected', (_i, text) => {
    expect(detect(text).filter((f) => f.ruleId === ruleId)).toEqual([]);
  });
});

describe('secretRules: masking (NFR-015)', () => {
  it('keeps at most a short prefix and suffix', () => {
    expect(maskSecret(cases.AWS_ACCESS_KEY)).toBe('AKIA************WXYZ');
    const m = maskSecret(cases.GITHUB_FINE_GRAINED);
    expect(m.startsWith('gith')).toBe(true);
    expect(m.endsWith(cases.GITHUB_FINE_GRAINED.slice(-4))).toBe(true);
    expect(m.replace(/\*/g, '').length).toBeLessThanOrEqual(8);
  });

  it('reveals less of short secrets and nothing of very short ones', () => {
    expect(maskSecret('Ab3dEf6hIj9k').replace(/\*/g, '').length).toBeLessThanOrEqual(4);
    expect(maskSecret('hunter2')).toMatch(/^\*+$/);
    expect(maskSecret('')).toMatch(/^\*+$/);
  });

  it('never returns the full secret value in any returned field', () => {
    const text = SECRET_CASES.flatMap((c) => c.positive.map((p) => p.text)).join('\n');
    const secrets = SECRET_CASES.flatMap((c) => c.positive.map((p) => p.secret));
    const findings = detect(text);
    expect(findings.length).toBeGreaterThanOrEqual(secrets.length);
    const serialized = JSON.stringify(findings);
    for (const s of secrets) {
      expect(serialized.includes(s), `leaked ${maskSecret(s)}`).toBe(false);
      // No long run of the secret either (beyond a short prefix/suffix).
      for (let i = 0; i + 9 <= s.length; i++) {
        const chunk = s.slice(i, i + 9);
        if (/^[A-Za-z0-9]+$/.test(chunk) && !/^(.)\1+$/.test(chunk)) {
          for (const f of findings) {
            for (const v of Object.values(f)) {
              if (typeof v === 'string') expect(v.includes(chunk)).toBe(false);
            }
          }
        }
      }
    }
  });
});

describe('secretRules: entropy rule ignores ordinary hashes', () => {
  it('computes Shannon entropy in bits per character', () => {
    expect(shannonEntropy('')).toBe(0);
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('abcd')).toBeCloseTo(2, 5);
  });

  it('does not flag sha512/sha1 integrity values, go.sum hashes, git SHAs or UUIDs', () => {
    const text = fs.readFileSync(path.join(fixtures, 'secrets/hashes.txt'), 'utf8');
    expect(detect(text)).toEqual([]);
  });

  it('finds nothing in the lockfile fixtures', () => {
    const files = listFiles(path.join(fixtures, 'lockfiles'));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const findings = detect(fs.readFileSync(file, 'utf8'));
      expect(findings, path.relative(fixtures, file)).toEqual([]);
    }
  });
});

describe('secretRules: known public client keys (QFP-006, FR-254)', () => {
  it('exports isPublicClientKey', () => {
    expect(typeof isPublicClientKey).toBe('function');
  });

  it('accepts an Algolia search key with appId and indexName within three lines', () => {
    const context = `appId: 'FAKEAPPID0',\napiKey: '${cases.ALGOLIA_SEARCH_KEY}',\nindexName: 'fake-index',`;
    expect(isPublicClientKey({ value: cases.ALGOLIA_SEARCH_KEY, keyName: 'apiKey', context })).toBe(true);
  });

  it('accepts an apiKey inside an object named algolia or docsearch', () => {
    for (const name of ['algolia: {', 'docsearch({', 'const algolia = {', '"docsearch": {']) {
      const context = `${name}\n  apiKey: '${cases.ALGOLIA_SEARCH_KEY}',\n}`;
      expect(isPublicClientKey({ value: cases.ALGOLIA_SEARCH_KEY, keyName: 'apiKey', context }), name).toBe(true);
    }
  });

  it('does not accept an Algolia admin key with the same shape', () => {
    expect(
      isPublicClientKey({ value: cases.ALGOLIA_ADMIN_KEY, keyName: 'adminApiKey', context: cases.DOCSEARCH_CONFIG }),
    ).toBe(false);
    const env = `ALGOLIA_APP_ID=FAKEAPPID0\nALGOLIA_INDEX_NAME=i\nALGOLIA_ADMIN_KEY=${cases.ALGOLIA_ADMIN_KEY}`;
    expect(isPublicClientKey({ value: cases.ALGOLIA_ADMIN_KEY, keyName: 'ALGOLIA_ADMIN_KEY', context: env })).toBe(false);
  });

  it('does not accept an apiKey with no appId and indexName nearby', () => {
    const context = `createClient({\n  apiKey: '${cases.ALGOLIA_SEARCH_KEY}',\n})`;
    expect(isPublicClientKey({ value: cases.ALGOLIA_SEARCH_KEY, keyName: 'apiKey', context })).toBe(false);
  });

  it('accepts Stripe publishable keys and not secret keys', () => {
    expect(isPublicClientKey({ value: cases.STRIPE_PUBLISHABLE_LIVE, keyName: 'STRIPE_KEY', context: '' })).toBe(true);
    expect(isPublicClientKey({ value: cases.STRIPE_PUBLISHABLE_TEST, keyName: 'stripeApiKey' })).toBe(true);
    expect(isPublicClientKey({ value: cases.STRIPE_SECRET, keyName: 'STRIPE_KEY', context: '' })).toBe(false);
  });

  it('accepts a Firebase web apiKey in an object with authDomain or projectId', () => {
    for (const field of ['authDomain: "fake.firebaseapp.com"', 'projectId: "fake-app"']) {
      const context = `const firebaseConfig = {\n  apiKey: "${cases.FIREBASE_AIZA_KEY}",\n  ${field},\n};`;
      expect(isPublicClientKey({ value: cases.FIREBASE_AIZA_KEY, keyName: 'apiKey', context }), field).toBe(true);
    }
    const plain = `const config = {\n  apiKey: "${cases.FIREBASE_WEB_KEY}",\n  region: "eu",\n};`;
    expect(isPublicClientKey({ value: cases.FIREBASE_WEB_KEY, keyName: 'apiKey', context: plain })).toBe(false);
  });

  it('does not let a sibling object lend authDomain to an apiKey', () => {
    const context = `{\n  a: { apiKey: "${cases.FIREBASE_WEB_KEY}" },\n  b: { projectId: "fake-app" },\n}`;
    expect(isPublicClientKey({ value: cases.FIREBASE_WEB_KEY, keyName: 'apiKey', context })).toBe(false);
  });

  it('accepts a Sentry DSN assigned to dsn', () => {
    expect(isPublicClientKey({ value: cases.SENTRY_DSN, keyName: 'dsn', context: `dsn: "${cases.SENTRY_DSN}"` })).toBe(true);
    expect(isPublicClientKey({ value: cases.SENTRY_DSN, keyName: 'SENTRY_DSN' })).toBe(true);
    // The key part of the DSN URL, as the generic rule would capture it.
    expect(
      isPublicClientKey({ value: cases.SENTRY_DSN_KEY, keyName: 'sentry', context: `dsn: '${cases.SENTRY_DSN}'` }),
    ).toBe(true);
    expect(isPublicClientKey({ value: cases.SENTRY_DSN, keyName: 'webhookUrl' })).toBe(false);
    expect(isPublicClientKey({ value: 'https://example.com/path', keyName: 'dsn' })).toBe(false);
  });

  it('returns false for an empty or missing value', () => {
    expect(isPublicClientKey({ value: '', keyName: 'apiKey' })).toBe(false);
    expect(isPublicClientKey({})).toBe(false);
  });

  it('the Secrets help text lists the recognised public key kinds', () => {
    const metrics = JSON.parse(fs.readFileSync(path.join(root, 'src/shared/help/metrics.json'), 'utf8'));
    const entry = (Array.isArray(metrics) ? metrics : metrics.metrics).find((m) => m.id === 'secret_findings');
    const screen = fs.readFileSync(path.join(root, 'src/shared/help/screens/deps.md'), 'utf8');
    for (const text of [entry.long, screen]) {
      for (const kind of ['Algolia', 'Stripe publishable', 'Firebase', 'Sentry DSN']) {
        expect(text).toContain(kind);
      }
    }
  });

  it.each(cases.PUBLIC_KEY_NEGATIVES.map((c) => [c.name, c]))('no finding: %s', (_name, c) => {
    expect(detect(c.text)).toEqual([]);
  });

  it.each(cases.PUBLIC_KEY_STILL_REPORTED.map((c) => [c.name, c]))('still reported: %s', (_name, c) => {
    const hits = detect(c.text).filter((f) => f.ruleId === c.ruleId);
    expect(hits).toHaveLength(1);
    const f = hits[0];
    const start = offsetOf(c.text, f.line, f.column);
    const end = offsetOf(c.text, f.endLine, f.endColumn);
    expect(c.text.slice(start, end)).toBe(c.secret);
  });
});

describe('secretRules: isolation', () => {
  it('imports nothing from src/worker, src/main, the database or the pipeline', () => {
    const src = fs.readFileSync(path.join(root, 'src/shared/secretRules.js'), 'utf8');
    const specifiers = [
      ...src.matchAll(/\bimport\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]/g),
      ...src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
      ...src.matchAll(/\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g),
      ...src.matchAll(/\bexport\s+[^'"]*?\s+from\s+['"]([^'"]+)['"]/g),
    ].map((m) => m[1]);
    for (const s of specifiers) {
      expect(s).not.toMatch(/worker|main|pipeline|stages?\b|(^|\/)db(\/|$)|insightDb|sqlite|electron/i);
    }
    // The module is pure: only Node built-ins (if any) are allowed.
    for (const s of specifiers) expect(s.startsWith('node:')).toBe(true);
  });
});
