// The ai-scope tools (TOOLS-002, epic 36 §3.2 / §3.4, FR-199) on the fixture
// insight.db: list_ai_outputs labels every row model_generated: true, and
// list_guard_log returns each decision's kind, provider, decision and reason,
// never the payload (sent_text) of a request, blocked or not.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { callTool, listTools } from '../../../../../src/main/ai/tools/registry.js';
import { openToolsDb } from '../../../../../src/main/ai/tools/toolsDb.js';
import { buildToolsFixture, COMMIT_A, COMMIT_B, BLOCKED_PAYLOAD, SECRET_MASKED } from './toolsFixture.js';

describe('ai-scope tools', () => {
  let fx;
  let db;
  const call = async (name, args = {}) => {
    const res = await callTool(name, args, { db });
    if (!res.ok) throw new Error(`${name}: ${res.error.message}`);
    return res.result;
  };

  beforeAll(async () => {
    fx = await buildToolsFixture();
    db = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
  });
  afterAll(() => {
    db.close();
    fx.cleanup();
  });

  it('are list_ai_outputs and list_guard_log', () => {
    expect(listTools().filter((t) => t.scope === 'ai').map((t) => t.name)).toEqual(['list_ai_outputs', 'list_guard_log']);
  });

  describe('list_ai_outputs', () => {
    it('lists answers, summaries, explanations, diagrams, the code map and narratives, each model_generated: true', async () => {
      const r = await call('list_ai_outputs');
      expect(r.rows.length).toBe(7);
      expect(r.total).toBe(7);
      for (const row of r.rows) expect(row.model_generated).toBe(true);
      expect(new Set(r.rows.map((x) => x.kind))).toEqual(new Set(['answer', 'summary', 'explanation', 'diagram', 'code_map', 'narrative']));
      // Newest first.
      const times = r.rows.map((x) => x.createdAt);
      expect(times).toEqual([...times].sort((a, b) => b - a));
      const answer = r.rows.find((x) => x.kind === 'answer' && x.commit === COMMIT_A);
      expect(answer).toMatchObject({ provider: 'openrouter', model: 'm1', title: 'What does run do?', content: 'It runs the CLI [lib/util.js:1].' });
    });

    it('filters by kind and by an explicit commit', async () => {
      const answers = await call('list_ai_outputs', { kind: 'answer' });
      expect(answers.rows.map((x) => x.title)).toEqual(['What does run do?', 'Old question?']);
      const old = await call('list_ai_outputs', { commit: COMMIT_B });
      expect(old.rows.map((x) => [x.kind, x.commit])).toEqual([['answer', COMMIT_B]]);
      for (const row of old.rows) expect(row.model_generated).toBe(true);
    });

    it('caps rows', async () => {
      const r = await call('list_ai_outputs', { limit: 2 });
      expect(r.rows).toHaveLength(2);
      expect(r.truncated).toBe(true);
      expect(r.rows.every((x) => x.model_generated === true)).toBe(true);
    });
  });

  describe('list_guard_log', () => {
    it('returns kind, provider, decision and reason, newest first', async () => {
      const r = await call('list_guard_log');
      expect(r.total).toBe(2);
      expect(r.rows.map((x) => [x.kind, x.provider, x.decision])).toEqual([
        ['explain', 'openrouter', 'blocked'],
        ['ask', 'openrouter', 'sent'],
      ]);
      expect(r.rows[0].reason).toMatch(/aws-access-key/);
      expect(typeof r.rows[1].reason).toBe('string');
    });

    it('never returns a payload, blocked or sent', async () => {
      const r = await call('list_guard_log');
      const text = JSON.stringify(r);
      expect(text).not.toContain(BLOCKED_PAYLOAD);
      expect(text).not.toContain('what does run do');
      expect(text).not.toContain(SECRET_MASKED);
      for (const row of r.rows) {
        expect(row).not.toHaveProperty('sentText');
        expect(row).not.toHaveProperty('sent_text');
        expect(row).not.toHaveProperty('payload');
      }
    });

    it('filters by decision and kind', async () => {
      expect((await call('list_guard_log', { decision: 'blocked' })).rows.map((x) => x.kind)).toEqual(['explain']);
      expect((await call('list_guard_log', { kind: 'ask' })).rows.map((x) => x.decision)).toEqual(['sent']);
    });
  });
});
