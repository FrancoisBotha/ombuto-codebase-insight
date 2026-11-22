// AIEXP-006 (epic 12 FR-079, FR-080, §10): pure view-model for module
// summaries: the Settings estimate before the first enabled run, the AI block
// shown in the Architecture inspector and the Files Summary tab, and the
// Indexing row of the optional AI enrichment stage.
import { describe, it, expect } from 'vitest';
import {
  summaryEstimateView, formatDuration, moduleSummaryBlock, aiStageLabels, SUMMARIES_SETTING_LABEL,
} from '../../../src/renderer/lib/moduleSummaryModel.js';

const EST = { commitSha: 'a91f3c2deadbeef', modules: 42, cached: 2, toSummarise: 40, estimatedPromptTokens: 80000, estimatedOutputTokens: 12000 };

describe('summaryEstimateView (§10: count and estimate before the first enabled run)', () => {
  it('names the setting as the epic does', () => {
    expect(SUMMARIES_SETTING_LABEL).toBe('Module summaries (LLM)');
  });

  it('shows the number of modules to summarise and a rough time for a local provider, with no cost', () => {
    const v = summaryEstimateView(EST, { remote: false, providerLabel: 'Local · Embedded' });
    expect(v.show).toBe(true);
    expect(v.count).toBe(40);
    expect(v.countText).toContain('40 modules to summarise');
    expect(v.timeText).toMatch(/^about /);
    expect(v.costText).toMatch(/no cost|free/i);
    expect(v.remote).toBe(false);
    expect(v.remoteNote).toBeNull();
    expect(v.tokensText).toContain('80,000');
  });

  it('adds a rough cost and a remote-provider note for a remote provider', () => {
    const v = summaryEstimateView(EST, { remote: true, providerLabel: 'OpenRouter' });
    expect(v.remote).toBe(true);
    expect(v.costText).toMatch(/\$\d/);
    expect(v.remoteNote).toContain('OpenRouter');
    expect(v.remoteNote).toMatch(/remote/i);
  });

  it('a remote run is estimated faster than a local one for the same tokens', () => {
    const local = summaryEstimateView(EST, { remote: false });
    const remote = summaryEstimateView(EST, { remote: true });
    expect(remote.seconds).toBeLessThan(local.seconds);
    expect(local.seconds).toBeGreaterThan(0);
  });

  it('says so when every module already has a summary for the commit', () => {
    const v = summaryEstimateView({ ...EST, cached: 42, toSummarise: 0 }, { remote: true });
    expect(v.show).toBe(true);
    expect(v.count).toBe(0);
    expect(v.countText).toMatch(/all 42 modules already/i);
    expect(v.costText).toBeNull();
    expect(v.timeText).toBeNull();
  });

  it('explains that the count needs an analysis when there are no modules (or no estimate)', () => {
    for (const e of [null, undefined, { modules: 0, toSummarise: 0 }]) {
      const v = summaryEstimateView(e, { remote: false });
      expect(v.count).toBe(0);
      expect(v.countText).toMatch(/after the first analysis/i);
    }
  });

  it('uses singular wording for one module', () => {
    const v = summaryEstimateView({ ...EST, modules: 1, cached: 0, toSummarise: 1 }, { remote: false });
    expect(v.countText).toContain('1 module to summarise');
  });
});

describe('formatDuration', () => {
  it('rounds to friendly units', () => {
    expect(formatDuration(20)).toBe('under a minute');
    expect(formatDuration(150)).toBe('about 3 min');
    expect(formatDuration(3 * 3600 + 20 * 60)).toBe('about 3 h 20 min');
    expect(formatDuration(2 * 3600)).toBe('about 2 h');
  });
});

const SUMMARY = {
  modulePath: 'src/payments', summaryMd: 'Handles Stripe webhooks and refunds.', provider: 'openrouter',
  model: 'anthropic/claude-sonnet', commitSha: 'a91f3c2deadbeef', createdAt: Date.UTC(2026, 10, 18) / 1000, guardLogId: 4,
};

describe('moduleSummaryBlock (FR-080: AI block with provider, model, commit and date)', () => {
  it('shows the summary text with provider, model, short commit and date, and a Regenerate action', () => {
    const b = moduleSummaryBlock({ ok: true, summary: SUMMARY }, { modulePath: 'src/payments' });
    expect(b.state).toBe('summary');
    expect(b.text).toBe(SUMMARY.summaryMd);
    expect(b.provider).toBe('openrouter');
    expect(b.model).toBe('anthropic/claude-sonnet');
    expect(b.commit).toBe('a91f3c2');
    expect(b.date).toBe('2026-11-18');
    expect(b.meta).toBe('openrouter · anthropic/claude-sonnet · a91f3c2 · 2026-11-18');
    expect(b.action).toEqual({ kind: 'regenerate', label: 'Regenerate', icon: 'refresh' });
    expect(b.label).toBe('Module summary · AI');
  });

  it('with no summary offers a Generate action instead of "Not analysed yet"', () => {
    const b = moduleSummaryBlock({ ok: true, summary: null }, { modulePath: 'src/payments' });
    expect(b.state).toBe('empty');
    expect(b.action).toEqual({ kind: 'generate', label: 'Generate', icon: 'creation' });
    expect(b.text).not.toMatch(/not analysed yet/i);
    expect(b.text).toContain('src/payments');
  });

  it('a loading state has no action', () => {
    const b = moduleSummaryBlock(null, { modulePath: 'src/payments', loading: true });
    expect(b.state).toBe('loading');
    expect(b.action).toBeNull();
  });

  it('a generating state keeps the old text and disables the action', () => {
    const b = moduleSummaryBlock({ ok: true, summary: SUMMARY }, { modulePath: 'src/payments', busy: true });
    expect(b.state).toBe('summary');
    expect(b.busy).toBe(true);
    expect(b.action.label).toBe('Regenerating…');
  });

  it('a failed generation shows the message and lets the user try again', () => {
    const b = moduleSummaryBlock({ ok: true, summary: null }, { modulePath: 'src/payments', error: { code: 'guard_blocked', message: 'Blocked by the outbound guard.' } });
    expect(b.error).toBe('Blocked by the outbound guard.');
    expect(b.action.kind).toBe('generate');
  });

  it('without a bridge (no-bridge failure) it reads as empty with Generate', () => {
    const b = moduleSummaryBlock({ ok: false, code: 'no-bridge', message: 'x', summary: null }, { modulePath: 'src/a' });
    expect(b.state).toBe('empty');
    expect(b.action.kind).toBe('generate');
  });

  it('without a module (file not analysed into a module) there is nothing to generate', () => {
    const b = moduleSummaryBlock(null, { modulePath: null });
    expect(b.state).toBe('none');
    expect(b.action).toBeNull();
  });

  it('a summary for another module (stale answer) is ignored', () => {
    const b = moduleSummaryBlock({ ok: true, summary: SUMMARY }, { modulePath: 'src/other' });
    expect(b.state).toBe('empty');
  });
});

describe('aiStageLabels (Indexing: AI enrichment is the optional stage)', () => {
  it('a skipped AI enrichment stage says it is off and gives the reason', () => {
    const l = aiStageLabels({ id: 'ai_enrichment', status: 'skipped', message: 'Module summaries (LLM) is off in Settings → Analysis.' });
    expect(l.unitLabel).toBe('Off in Repository Settings');
    expect(l.note).toContain('off in Settings');
  });

  it('a skipped stage with another reason keeps the reason and a generic label', () => {
    const l = aiStageLabels({ id: 'ai_enrichment', status: 'skipped', message: 'No modules to summarise for this commit.' });
    expect(l.unitLabel).toBe('Skipped');
    expect(l.note).toBe('No modules to summarise for this commit.');
  });

  it('pending before the run reaches it, with a hint about the setting', () => {
    expect(aiStageLabels({ id: 'ai_enrichment', status: 'pending' }, { enabled: false }).unitLabel).toBe('Off in Repository Settings');
    expect(aiStageLabels({ id: 'ai_enrichment', status: 'pending' }, { enabled: true }).unitLabel).toBe('modules');
  });

  it('running and done stages count modules', () => {
    expect(aiStageLabels({ id: 'ai_enrichment', status: 'running', message: 'src/a' }).unitLabel).toBe('modules');
    expect(aiStageLabels({ id: 'ai_enrichment', status: 'done' }).unitLabel).toBe('summaries written');
  });

  it('returns null for other stages', () => {
    expect(aiStageLabels({ id: 'transform', status: 'skipped' })).toBeNull();
  });
});
