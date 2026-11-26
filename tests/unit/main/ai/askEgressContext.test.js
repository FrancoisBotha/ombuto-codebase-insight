// EGRS-009 (epic 35 §3 "Ask"): Ask the Codebase has the destination inventory
// as a context source. A question about the code's external services gets the
// inventory (destinations with their service, capabilities, sites, when they
// run, confidence, and the phone-home flags with the repo's allowlist applied)
// in the prompt, plus the call sites' code as citable snippets. Other
// questions are untouched.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runAsk } from '../../../../src/main/ai/askGraph.js';
import { buildPrompt } from '../../../../src/main/ai/askNodes/buildPrompt.js';
import {
  ASK_CONTEXT_SOURCES, isEgressQuestion, egressInventoryContext, gatherAskContext,
} from '../../../../src/main/ai/askContextSources.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';

const TELEMETRY_JS = [
  "import * as Sentry from '@sentry/node';",
  "import os from 'node:os';",
  '',
  "Sentry.init({ dsn: 'https://o1.ingest.sentry.io/42', serverName: os.hostname() });",
  '',
  'export const ready = true;',
  '',
].join('\n'); // 6 lines

const GITHUB_JS = [
  'export async function repos(user) {',
  '  const r = await fetch(`https://api.github.com/users/${user}/repos`);',
  '  return r.json();',
  '}',
  '',
].join('\n'); // 4 lines

const FILES = [
  { path: 'src/telemetry.js', content: TELEMETRY_JS },
  { path: 'src/github.js', content: GITHUB_JS },
  { path: 'src/util.js', content: 'export const add = (a, b) => a + b;\n' },
];

function seedEgress(db) {
  const dest = db.prepare('INSERT INTO metric_egress_destination VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  dest.run(COMMIT_A, 'o1.ingest.sentry.io', 'o1.ingest.sentry.io', 'Sentry', '["telemetry"]', 1, '["startup"]', 1, 0, 0, '@sentry/node', 'confirmed');
  dest.run(COMMIT_A, 'api.github.com', 'api.github.com', null, '["http"]', 1, '["user"]', 0, 0, 0, null, 'confirmed');
  dest.run(COMMIT_A, 'from UPDATE_URL', null, null, '["update"]', 0, '["unknown"]', 0, 0, 0, null, 'likely');
  const site = db.prepare('INSERT INTO metric_egress_site VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  site.run(COMMIT_A, 'src/telemetry.js', 4, null, 'telemetry', '@sentry/node', 'Sentry.init', 'o1.ingest.sentry.io', 'literal', null, 'confirmed', 'startup', '[]', '["os.hostname"]');
  site.run(COMMIT_A, 'src/github.js', 2, null, 'http', null, 'fetch', 'api.github.com', 'literal', null, 'confirmed', 'user', '[]', '[]');
}

function stubProvider(reply) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider: 'embedded', model: 'm', badge: 'Local · Embedded' }),
    generate({ messages }) {
      calls.push({ messages: structuredClone(messages) });
      return createGenerationStream(async (push) => {
        push(reply);
        return { provider: 'embedded', model: 'm', text: reply, cancelled: false };
      });
    },
  };
}

const QUESTION = 'What external services does this call?';

describe('Ask context sources: the destination inventory (EGRS-009)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
    seedEgress(db);
  });
  afterEach(() => t.cleanup());

  it('is a registered context source', () => {
    expect(ASK_CONTEXT_SOURCES.map((s) => s.id)).toContain('egress');
  });

  it.each([
    QUESTION,
    'Which third-party APIs does it talk to?',
    'Does this app phone home?',
    'What network calls are made at start-up?',
    'List the outbound HTTP requests',
    'Is there any telemetry?',
  ])('recognises an external-services question: %s', (q) => {
    expect(isEgressQuestion(q)).toBe(true);
  });

  it.each(['Where is createSession?', 'How is the session token signed?', 'What does add() return?'])('ignores other questions: %s', (q) => {
    expect(isEgressQuestion(q)).toBe(false);
  });

  it('builds the inventory with services, capabilities, sites, timing, confidence and flags', () => {
    const ctx = egressInventoryContext(db, { commitSha: COMMIT_A, allowlist: [] });
    expect(ctx.label).toBe('Destination inventory');
    expect(ctx.text).toMatch(/3 destinations/);
    const sentry = ctx.text.split('\n').find((l) => l.includes('o1.ingest.sentry.io'));
    expect(sentry).toContain('Sentry');
    expect(sentry).toContain('telemetry');
    expect(sentry).toContain('start-up');
    expect(sentry).toContain('confirmed');
    expect(sentry).toMatch(/flagged/i);
    expect(sentry).toContain('src/telemetry.js:4');
    expect(sentry).toContain('os.hostname');
    expect(ctx.text).toContain('from UPDATE_URL');
    expect(ctx.text).toMatch(/lower bound/i);
  });

  it('applies the expected-services allowlist: an expected destination is not flagged', () => {
    const ctx = egressInventoryContext(db, { commitSha: COMMIT_A, allowlist: [{ kind: 'host', value: 'o1.ingest.sentry.io' }] });
    const sentry = ctx.text.split('\n').find((l) => l.includes('o1.ingest.sentry.io'));
    expect(sentry).toMatch(/expected/);
    expect(sentry).not.toMatch(/flagged/i);
  });

  it('returns null when the commit has no inventory or the tables are missing', () => {
    expect(egressInventoryContext(db, { commitSha: 'c'.repeat(40) })).toBeNull();
    db.exec('DROP TABLE metric_egress_site; DROP TABLE metric_egress_destination;');
    expect(egressInventoryContext(db, { commitSha: COMMIT_A })).toBeNull();
    expect(gatherAskContext(db, { question: QUESTION, commitSha: COMMIT_A, tokenBudget: 3000 })).toEqual({ sources: [], snippets: [], tokensUsed: 0 });
  });

  it('adds the call sites as citable snippets within its share of the budget', () => {
    const r = gatherAskContext(db, { question: QUESTION, commitSha: COMMIT_A, tokenBudget: 3000 });
    expect(r.sources.map((s) => s.id)).toEqual(['egress']);
    const paths = r.snippets.map((s) => s.path);
    expect(paths).toEqual(expect.arrayContaining(['src/telemetry.js', 'src/github.js']));
    const tel = r.snippets.find((s) => s.path === 'src/telemetry.js');
    expect(tel.startLine).toBeLessThanOrEqual(4);
    expect(tel.endLine).toBeGreaterThanOrEqual(4);
    expect(tel.text).toContain('Sentry.init');
    expect(tel.blobSha).toMatch(/^[0-9a-f]{40}$/);
    expect(r.tokensUsed).toBeLessThanOrEqual(3000);
    expect(gatherAskContext(db, { question: 'Where is add?', commitSha: COMMIT_A, tokenBudget: 3000 })).toEqual({ sources: [], snippets: [], tokensUsed: 0 });
  });

  it('puts the inventory in the prompt only when there is one', () => {
    const plain = buildPrompt({ question: 'Q', snippets: [] });
    const withCtx = buildPrompt({ question: 'Q', snippets: [], contextSources: [{ id: 'egress', label: 'Destination inventory', text: '- api.github.com' }] });
    expect(plain.at(-1).content).not.toContain('Destination inventory');
    expect(withCtx.at(-1).content).toContain('Destination inventory');
    expect(withCtx.at(-1).content).toContain('- api.github.com');
    expect(withCtx[0]).toEqual(plain[0]);
  });

  it('answers the fixture question from the inventory, with valid citations to the call sites', async () => {
    const provider = stubProvider('It calls Sentry at start-up [src/telemetry.js:4-4] and GitHub from a user action [src/github.js:2-2].');
    const out = await runAsk({
      db,
      provider,
      question: QUESTION,
      commitSha: COMMIT_A,
      tokenBudget: 3000,
      egressAllowlist: [{ kind: 'host', value: 'api.github.com' }],
      retrieve: () => ({ snippets: [], filesRead: 0, linesRead: 0 }),
    });
    expect(out.status).toBe('done');
    const user = provider.calls[0].messages.at(-1).content;
    expect(user).toContain('Destination inventory');
    expect(user).toContain('o1.ingest.sentry.io');
    expect(user.split('\n').find((l) => l.includes('api.github.com') && l.startsWith('-'))).toMatch(/expected/);
    expect(user).toContain('Sentry.init');
    expect(out.citations.length).toBe(2);
    expect(out.citations.every((c) => c.isValid)).toBe(true);
    expect(out.snippets.map((s) => s.path)).toEqual(expect.arrayContaining(['src/telemetry.js', 'src/github.js']));
  });

  it('leaves other questions exactly as before', async () => {
    const provider = stubProvider('add adds [src/util.js:1-1].');
    const snippets = [{ path: 'src/util.js', blobSha: 'x'.repeat(40), startLine: 1, endLine: 1, text: 'export const add = (a, b) => a + b;' }];
    await runAsk({ db, provider, question: 'What does add return?', commitSha: COMMIT_A, tokenBudget: 3000, retrieve: () => ({ snippets, filesRead: 1, linesRead: 1 }) });
    expect(provider.calls[0].messages).toEqual(buildPrompt({ question: 'What does add return?', snippets: snippets.map((s) => ({ ...s, leg: 'lexical', legs: ['lexical'] })) }));
  });
});
