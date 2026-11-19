// @vitest-environment happy-dom
// GUARD-007 (epic 11 FR-069, FR-072): on a guard decision request a modal
// opens in the warning tone, lists each flagged span in context with its rule,
// offers Send redacted / Send anyway / Cancel and returns the choice over IPC.
// With "ask before each request" it also shows the exact payload.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import GuardDecisionDialog from '../../../src/renderer/components/shell/GuardDecisionDialog.vue';
import { useGuardStore } from '../../../src/renderer/stores/guardStore.js';

function makeBridge() {
  let listeners = [];
  const b = {
    emit: (ev) => listeners.forEach((l) => l(ev)),
    listenerCount: () => listeners.length,
    guard: {
      onDecision: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
      respond: vi.fn(async () => true),
    },
  };
  window.insight = b;
  return b;
}

const request = (over = {}) => ({
  type: 'request', requestId: 'guard-1', askRequestId: 'r1', provider: 'openrouter', model: 'm', requestKind: 'ask',
  decision: 'warn', reason: 'Personal data found.', askBeforeEachRequest: false,
  findings: [
    { tier: 'pii', rule: 'email', action: 'warn', message: 1, span: { start: 9, end: 26 }, excerpt: 'alice@example.com', context: { before: 'contact: ', match: 'alice@example.com', after: ' now' } },
    { tier: 'denyList', rule: 'path', action: 'warn', message: 1, span: { start: 30, end: 45 }, excerpt: 'secret/plan.md', context: { before: 'see ', match: 'secret/plan.md', after: '' } },
  ],
  redactedPreview: [{ role: 'user', content: 'contact: [REDACTED:email]' }],
  payload: null, choices: ['send_redacted', 'send_anyway', 'cancel'], timeoutMs: 300000,
  ...over,
});

let pinia;
let wrapper;
let bridge;

async function mountDialog() {
  wrapper = mount(GuardDecisionDialog, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}
const q = (sel) => wrapper.find(`[data-test="${sel}"]`);
const qa = (sel) => wrapper.findAll(`[data-test="${sel}"]`);

describe('Guard decision dialog (GUARD-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    bridge = makeBridge();
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    useGuardStore().stop();
    delete window.insight;
  });

  it('is closed until a decision request arrives', async () => {
    await mountDialog();
    expect(q('guard-dialog').exists()).toBe(false);
    expect(bridge.guard.onDecision).toHaveBeenCalledTimes(1);
  });

  it('opens in the warning tone and lists each flagged span in context with its rule', async () => {
    await mountDialog();
    bridge.emit(request());
    await flushPromises();
    const dlg = q('guard-dialog');
    expect(dlg.exists()).toBe(true);
    expect(dlg.attributes('data-tone')).toBe('warning');
    expect(dlg.attributes('role')).toBe('dialog');
    const rows = qa('guard-finding');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('[data-test="guard-finding-match"]').text()).toBe('alice@example.com');
    expect(rows[0].text()).toContain('contact:');
    expect(rows[0].text()).toContain('now');
    expect(rows[0].find('[data-test="guard-finding-rule"]').text()).toContain('Email address');
    expect(rows[1].find('[data-test="guard-finding-rule"]').text()).toContain('Deny-listed path');
    expect(q('guard-reason').text()).toContain('Personal data found.');
    expect(q('guard-payload').exists()).toBe(false);
    expect(qa('guard-choice').map((b) => b.text())).toEqual(['Send redacted', 'Send anyway', 'Cancel']);
  });

  it.each([
    ['send_redacted', 0],
    ['send_anyway', 1],
    ['cancel', 2],
  ])('returns %s over IPC and closes', async (choice, index) => {
    await mountDialog();
    bridge.emit(request());
    await flushPromises();
    await qa('guard-choice')[index].trigger('click');
    await flushPromises();
    expect(bridge.guard.respond).toHaveBeenCalledWith('guard-1', choice);
    expect(q('guard-dialog').exists()).toBe(false);
  });

  it('shows the exact payload with "ask before each request"', async () => {
    await mountDialog();
    bridge.emit(request({
      askBeforeEachRequest: true, decision: 'send', findings: [],
      payload: [{ role: 'system', content: 'You answer questions' }, { role: 'user', content: 'Snippets:\n[1] src/auth.js\nWhere is auth?' }],
    }));
    await flushPromises();
    const payload = q('guard-payload');
    expect(payload.exists()).toBe(true);
    const parts = qa('guard-payload-message');
    expect(parts).toHaveLength(2);
    expect(parts[0].text()).toContain('system');
    expect(parts[0].text()).toContain('You answer questions');
    expect(parts[1].find('pre').text()).toBe('Snippets:\n[1] src/auth.js\nWhere is auth?');
  });

  it('closes when main closes the request (timeout, abort) without answering', async () => {
    await mountDialog();
    bridge.emit(request());
    await flushPromises();
    bridge.emit({ type: 'closed', requestId: 'guard-1', choice: 'cancel', reason: 'timeout' });
    await flushPromises();
    expect(q('guard-dialog').exists()).toBe(false);
    expect(bridge.guard.respond).not.toHaveBeenCalled();
  });

  it('shows queued requests one after another', async () => {
    await mountDialog();
    bridge.emit(request());
    bridge.emit(request({ requestId: 'guard-2', reason: 'Second' }));
    await flushPromises();
    expect(q('guard-reason').text()).toContain('Personal data found.');
    await qa('guard-choice')[2].trigger('click');
    await flushPromises();
    expect(q('guard-reason').text()).toContain('Second');
  });

  it('Escape cancels', async () => {
    await mountDialog();
    bridge.emit(request());
    await flushPromises();
    await q('guard-dialog').trigger('keydown', { key: 'Escape' });
    await flushPromises();
    expect(bridge.guard.respond).toHaveBeenCalledWith('guard-1', 'cancel');
  });
});
