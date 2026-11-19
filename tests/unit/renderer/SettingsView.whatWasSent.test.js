// @vitest-environment happy-dom
// GUARD-008 (epic 11 FR-074): Settings → "What was sent" lists guard_log
// newest first in a table, opens an entry's detail card (payload hash,
// findings with rule and action, the exact sent text when kept, otherwise a
// note) and shows an empty state when no remote request has been made. The
// preload bridge is stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const ENTRIES = [
  {
    id: 2, createdAt: 2000, provider: 'anthropic', model: 'claude-sonnet-5-5', requestKind: 'ask',
    payloadSha256: 'f'.repeat(64), payloadBytes: 900, action: 'sent', findingCount: 0,
    findingsByTier: { secret: 0, pii: 0, denyList: 0 }, hasSentText: true, answerId: 8,
  },
  {
    id: 1, createdAt: 1000, provider: 'openrouter', model: 'openai/gpt-5', requestKind: 'ask',
    payloadSha256: 'a'.repeat(64), payloadBytes: 4096, action: 'redacted', findingCount: 2,
    findingsByTier: { secret: 1, pii: 1, denyList: 0 }, hasSentText: false, answerId: 7,
  },
];

const DETAIL = {
  1: {
    ...ENTRIES[1],
    findings: [
      { tier: 'secret', rule: 'github-pat', action: 'redact', span: { start: 3, end: 40 }, message: 'GitHub token' },
      { tier: 'pii', rule: 'email', action: 'warn', span: { start: 50, end: 60 }, message: 'Email address' },
    ],
    sentText: null,
  },
  2: { ...ENTRIES[0], findings: [], sentText: 'The exact text that went out.' },
};

function makeBridge({ entries = ENTRIES } = {}) {
  const b = {
    repo: { refresh: vi.fn(async () => ({ ok: true })), info: vi.fn(async () => null) },
    settings: {
      onlineLookups: vi.fn(async () => true),
      secretScan: vi.fn(async () => true),
    },
    guard: {
      log: vi.fn(async () => ({ total: entries.length, offset: 0, limit: 50, hasMore: false, entries })),
      logEntry: vi.fn(async (id) => DETAIL[id] ?? null),
    },
  };
  window.insight = b;
  return b;
}

let pinia;
let wrapper;

async function mountSettings(extra) {
  useInsightStore().go('settings', extra);
  wrapper = mount(SettingsView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } },
  });
  await flushPromises();
  return wrapper;
}

const section = () => wrapper.find('[data-what-was-sent]');
const rows = () => wrapper.findAll('[data-guard-log-row]');
const detail = () => wrapper.find('[data-guard-log-detail]');

describe('Settings → What was sent (GUARD-008)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('lists guard_log entries newest first with time, provider, model, kind, bytes, action and finding counts', async () => {
    const b = makeBridge({ entries: [ENTRIES[1], ENTRIES[0]] });
    await mountSettings();
    expect(b.guard.log).toHaveBeenCalled();
    expect(section().exists()).toBe(true);
    expect(section().text()).toContain('What was sent');
    const headers = section().findAll('th').map((th) => th.text());
    expect(headers).toEqual(['Time', 'Provider', 'Model', 'Kind', 'Bytes', 'Action', 'Findings']);
    expect(rows().map((r) => r.attributes('data-guard-log-row'))).toEqual(['2', '1']);
    const cells = rows()[1].findAll('td').map((td) => td.text());
    expect(cells[1]).toBe('OpenRouter');
    expect(cells[2]).toBe('openai/gpt-5');
    expect(cells[3]).toBe('Ask');
    expect(cells[4]).toBe('4.0 KB');
    expect(cells[5]).toBe('Redacted');
    expect(cells[6]).toBe('1 secret · 1 PII');
  });

  it('opens the detail card with hash, findings and a not-kept note when the text was not kept', async () => {
    const b = makeBridge();
    await mountSettings();
    expect(detail().exists()).toBe(false);
    await rows()[1].trigger('click');
    await flushPromises();
    expect(b.guard.logEntry).toHaveBeenCalledWith(1);
    expect(rows()[1].attributes('data-selected')).toBe('true');
    const d = detail();
    expect(d.text()).toContain('a'.repeat(64));
    const findings = d.findAll('[data-guard-finding]');
    expect(findings).toHaveLength(2);
    expect(findings[0].text()).toContain('github-pat');
    expect(findings[0].text()).toContain('Redacted');
    expect(findings[1].text()).toContain('email');
    expect(findings[1].text()).toContain('Warned');
    expect(d.find('[data-guard-sent-text]').exists()).toBe(false);
    expect(d.find('[data-guard-not-kept]').text()).toMatch(/full (sent )?text was not kept/i);
  });

  it('shows the exact sent text when it was kept', async () => {
    makeBridge();
    await mountSettings();
    await rows()[0].trigger('click');
    await flushPromises();
    expect(detail().find('[data-guard-sent-text]').text()).toBe('The exact text that went out.');
    expect(detail().find('[data-guard-not-kept]').exists()).toBe(false);
  });

  it('opens the entry named by the navigation (the Ask link)', async () => {
    const b = makeBridge();
    await mountSettings({ guardLogSel: 1 });
    expect(b.guard.logEntry).toHaveBeenCalledWith(1);
    expect(detail().text()).toContain('a'.repeat(64));
  });

  it('shows an empty state when no remote requests have been made', async () => {
    makeBridge({ entries: [] });
    await mountSettings();
    expect(rows()).toHaveLength(0);
    expect(section().find('table').exists()).toBe(false);
    expect(section().find('[data-guard-log-empty]').text()).toMatch(/no remote requests/i);
  });
});
