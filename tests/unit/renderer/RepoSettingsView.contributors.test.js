// @vitest-environment happy-dom
// AUTHID-010 (epic 46 FR-228): Repository Settings → Contributors. The user
// reviews the identities the last Transform resolved (name, kind badge, commit
// count, member records with the rule that merged each), accepts or dismisses
// suggested same-name merges, merges selected identities, splits a record out
// and sets a kind. Changes are saved as author aliases (AUTHID-009) and apply
// from the next analysis: "Re-analyse to apply" with a button that starts one.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import RepoSettingsView from '../../../src/renderer/views/RepoSettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };

const m = (authorId, name, email, mergeRule, commitCount) => ({ authorId, name, email, mailmapName: null, mailmapEmail: null, commitCount, mergeRule });
const IDENTITIES = [
  { identityId: 1, displayName: 'Kyohei Fukuda', kind: 'human', commitCount: 499, members: [m(1, 'Kyohei Fukuda', 'k@a.com', 'none', 385), m(4, 'Kyohei Fukuda', 'K@A.com', 'email', 114)] },
  { identityId: 3, displayName: 'dependabot[bot]', kind: 'bot', commitCount: 260, members: [m(3, 'dependabot[bot]', 'bot@github.com', 'none', 260)] },
  { identityId: 5, displayName: 'Cursor Agent', kind: 'agent', commitCount: 61, members: [m(5, 'Cursor Agent', 'cursoragent@cursor.com', 'none', 61)] },
  { identityId: 2, displayName: 'Kyohei Fukuda', kind: 'human', commitCount: 5, members: [m(2, 'Kyohei Fukuda', 'k@home.local', 'none', 5)] },
];
const SUGGESTIONS = [{ name: 'Kyohei Fukuda', identityIds: [1, 2] }];

function makeBridge({ identities = IDENTITIES, suggestions = SUGGESTIONS, aliases = [] } = {}) {
  const saved = { aliases: [...aliases] };
  return {
    saved,
    repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
    overview: { summary: vi.fn(async () => null) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: [], applied: [], excludedFiles: 0, pending: false })),
      ownershipRisks: vi.fn(async () => 'auto'),
      entryPoints: vi.fn(async () => ({ entries: [], pending: false })),
      securitySuppressions: vi.fn(async () => ({ rules: [] })),
      authorIdentities: vi.fn(async () => ({ aliases: saved.aliases, identities, suggestions })),
      authorAliases: vi.fn(async () => ({ aliases: saved.aliases })),
      setAuthorAliases: vi.fn(async (list) => {
        saved.aliases = list;
        return { ok: true, aliases: list, pending: true };
      }),
    },
  };
}

let pinia;
let wrapper;

async function mountView(bridge) {
  window.insight = bridge;
  useRepoStore().repo = ALPHA;
  const store = useInsightStore();
  store.go('overview');
  store.openRepoSettings();
  wrapper = mount(RepoSettingsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await flushPromises();
  return wrapper;
}

const section = (w) => w.find('[data-repo-settings-section="contributors"]');
const identityRow = (w, id) => w.find(`[data-contributor-identity="${id}"]`);

describe('Repository Settings → Contributors (AUTHID-010)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    globalThis.localStorage?.clear?.();
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('lists identities with name, kind badge, commit count and member records with their merge rule', async () => {
    const w = await mountView(makeBridge());
    expect(section(w).exists()).toBe(true);
    expect(section(w).text()).toContain('Contributors');
    const rows = w.findAll('[data-contributor-identity]');
    expect(rows.map((r) => r.attributes('data-contributor-identity'))).toEqual(['1', '3', '5', '2']);
    const kyohei = identityRow(w, 1);
    expect(kyohei.find('[data-contributor-name]').text()).toBe('Kyohei Fukuda');
    expect(kyohei.find('[data-contributor-kind]').text()).toBe('Human');
    expect(kyohei.find('[data-contributor-commits]').text()).toContain('499');
    const members = kyohei.findAll('[data-contributor-member]');
    expect(members).toHaveLength(2);
    expect(members[1].text()).toContain('K@A.com');
    expect(members[1].find('[data-contributor-member-rule]').text()).toBe('Same email');
    expect(members[1].text()).toContain('114');
    expect(identityRow(w, 3).find('[data-contributor-kind]').text()).toBe('Bot');
    expect(identityRow(w, 5).find('[data-contributor-kind]').text()).toBe('Agent');
  });

  it('lists suggested merges with Merge and Dismiss', async () => {
    const bridge = makeBridge();
    const w = await mountView(bridge);
    const s = w.findAll('[data-contributor-suggestion]');
    expect(s).toHaveLength(1);
    expect(s[0].text()).toContain('Kyohei Fukuda');
    await s[0].find('[data-contributor-suggestion-merge]').trigger('click');
    await flushPromises();
    expect(bridge.settings.setAuthorAliases).toHaveBeenCalledTimes(1);
    const [list] = bridge.settings.setAuthorAliases.mock.calls[0];
    expect(list).toHaveLength(1);
    expect(list[0].authors.map((a) => a.email)).toEqual(['k@a.com', 'K@A.com', 'k@home.local']);
    // Accepted: the suggestion is no longer offered.
    expect(w.findAll('[data-contributor-suggestion]')).toHaveLength(0);
  });

  it('Dismiss hides the suggestion without saving an alias, and it stays dismissed', async () => {
    const bridge = makeBridge();
    let w = await mountView(bridge);
    await w.find('[data-contributor-suggestion-dismiss]').trigger('click');
    await flushPromises();
    expect(w.findAll('[data-contributor-suggestion]')).toHaveLength(0);
    expect(bridge.settings.setAuthorAliases).not.toHaveBeenCalled();
    wrapper.unmount();
    w = await mountView(bridge);
    expect(w.findAll('[data-contributor-suggestion]')).toHaveLength(0);
  });

  it('merges two or more selected identities', async () => {
    const bridge = makeBridge();
    const w = await mountView(bridge);
    const merge = () => w.find('[data-contributors-merge-selected]');
    expect(merge().attributes('disabled')).toBeDefined();
    await identityRow(w, 3).find('[data-contributor-select]').setValue(true);
    expect(merge().attributes('disabled')).toBeDefined();
    await identityRow(w, 5).find('[data-contributor-select]').setValue(true);
    expect(merge().attributes('disabled')).toBeUndefined();
    await merge().trigger('click');
    await flushPromises();
    const [list] = bridge.settings.setAuthorAliases.mock.calls[0];
    expect(list).toEqual([{ authors: [{ name: 'dependabot[bot]', email: 'bot@github.com' }, { name: 'Cursor Agent', email: 'cursoragent@cursor.com' }] }]);
  });

  it('splits a member record out of an identity', async () => {
    const bridge = makeBridge();
    const w = await mountView(bridge);
    // A one-record identity has nothing to split.
    expect(identityRow(w, 3).find('[data-contributor-member-split]').exists()).toBe(false);
    const members = identityRow(w, 1).findAll('[data-contributor-member]');
    await members[1].find('[data-contributor-member-split]').trigger('click');
    await flushPromises();
    const [list] = bridge.settings.setAuthorAliases.mock.calls[0];
    expect(list).toEqual([{ authors: [{ name: 'Kyohei Fukuda', email: 'K@A.com' }], standalone: true }]);
  });

  it('sets a kind to human, bot or agent', async () => {
    const bridge = makeBridge();
    const w = await mountView(bridge);
    const select = identityRow(w, 3).find('[data-contributor-kind-select]');
    expect(select.findAll('option').map((o) => o.element.value)).toEqual(['human', 'bot', 'agent']);
    await select.setValue('human');
    await flushPromises();
    const [list] = bridge.settings.setAuthorAliases.mock.calls[0];
    expect(list).toEqual([{ authors: [{ name: 'dependabot[bot]', email: 'bot@github.com' }], kind: 'human' }]);
  });

  it('after a change says "Re-analyse to apply" with a button that starts an analysis', async () => {
    const bridge = makeBridge();
    const w = await mountView(bridge);
    expect(w.find('[data-contributors-pending]').exists()).toBe(false);
    await identityRow(w, 3).find('[data-contributor-kind-select]').setValue('agent');
    await flushPromises();
    const pending = w.find('[data-contributors-pending]');
    expect(pending.exists()).toBe(true);
    expect(pending.text()).toContain('Re-analyse to apply');
    await pending.find('[data-contributors-reanalyse]').trigger('click');
    await flushPromises();
    expect(bridge.repo.refresh).toHaveBeenCalledTimes(1);
  });

  it('shows a save error and no pending notice when main refuses', async () => {
    const bridge = makeBridge();
    bridge.settings.setAuthorAliases = vi.fn(async () => ({ ok: false, message: 'Author alias 1: bad.' }));
    const w = await mountView(bridge);
    await identityRow(w, 3).find('[data-contributor-kind-select]').setValue('agent');
    await flushPromises();
    expect(w.find('[data-contributors-error]').text()).toContain('Author alias 1: bad.');
    expect(w.find('[data-contributors-pending]').exists()).toBe(false);
  });

  it('shows an empty state for a repository without history', async () => {
    const w = await mountView(makeBridge({ identities: [], suggestions: [] }));
    expect(w.find('[data-contributors-empty]').exists()).toBe(true);
    expect(w.findAll('[data-contributor-identity]')).toHaveLength(0);
    expect(w.find('[data-contributors-merge-selected]').exists()).toBe(false);
  });

  it('still renders the other sections when the bridge has no identities call', async () => {
    const bridge = makeBridge();
    delete bridge.settings.authorIdentities;
    const w = await mountView(bridge);
    expect(section(w).exists()).toBe(true);
    expect(w.find('[data-contributors-empty]').exists()).toBe(true);
  });
});

describe('Contributor emails stay in the Contributors section (AUTHID-010)', () => {
  const SRC = join(process.cwd(), 'src');
  const walk = (dir) => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const rel = (p) => relative(SRC, p).split(sep).join('/');
  // The only modules that may reach the identities read (and so the emails).
  const ALLOWED = new Set([
    'main/main.js',
    'main/queries/authorIdentityQueries.js',
    'main/settings/authorAliasesIpc.js',
    'preload/preload.cjs',
    'shared/ipcChannels.js',
    'renderer/data/insightData.js',
    'renderer/components/settings/ContributorsSection.vue',
  ]);

  it('only the settings path reads the identities with emails; no AI, report or MCP module does', () => {
    const users = walk(SRC)
      .filter((p) => /\.(m?js|cjs|vue)$/.test(p))
      .filter((p) => /\bgetAuthorIdentities\b|\.authorIdentities\(|SETTINGS_AUTHOR_IDENTITIES/.test(readFileSync(p, 'utf8')))
      .map(rel);
    expect(users.length).toBeGreaterThan(0);
    for (const u of users) expect(ALLOWED, u).toContain(u);
    expect(users).toContain('renderer/components/settings/ContributorsSection.vue');
  });
});
