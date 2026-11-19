// @vitest-environment happy-dom
// LCLI-006 (epic 13 FR-082..FR-084): Settings → LLM Provider → Local CLI is a
// real pane. It lists the detected CLIs (name, path, version, signed-in
// status; missing ones greyed out, not selectable, with their install
// command), edits / saves / resets the selected CLI's command template, runs
// the guarded Test, and has the "Let the CLI read the repo directly (bypasses
// guardrails)" toggle with its yellow warning.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import LocalCliPane from '../../../src/renderer/components/settings/LocalCliPane.vue';
import { formatCliTemplate, parseCliTemplate, signedInLabel } from '../../../src/renderer/lib/localCliModel.js';

const DEFAULTS = {
  'cli:claude': ['-p', '--output-format', 'json', '--tools', ''],
  'cli:codex': ['exec', '--skip-git-repo-check', '-'],
  'cli:gemini': ['--output-format', 'json'],
};
const BYPASS_DEFAULTS = {
  'cli:claude': ['-p', '--output-format', 'json', '--tools', 'Read,Grep,Glob'],
  'cli:codex': DEFAULTS['cli:codex'],
  'cli:gemini': DEFAULTS['cli:gemini'],
};

const CLIS = [
  { id: 'cli:claude', cliId: 'claude', displayName: 'Claude Code', installed: true, path: '/usr/local/bin/claude', version: '2.0.14', signedIn: true, installCommand: 'npm i -g @anthropic-ai/claude-code' },
  { id: 'cli:codex', cliId: 'codex', displayName: 'Codex', installed: true, path: '/opt/homebrew/bin/codex', version: '0.46.0', signedIn: 'unknown', installCommand: 'npm i -g @openai/codex' },
  { id: 'cli:gemini', cliId: 'gemini', displayName: 'Gemini CLI', installed: false, path: null, version: null, signedIn: 'unknown', installCommand: 'npm i -g @google/gemini-cli' },
];

function makeBridge({ clis = CLIS, selected = 'cli:claude', bypass = false, test } = {}) {
  const state = {
    selected,
    bypass,
    templates: Object.fromEntries(Object.keys(DEFAULTS).map((id) => [id, { args: [...DEFAULTS[id]], bypassArgs: [...BYPASS_DEFAULTS[id]] }])),
  };
  const view = () => ({
    selected: state.selected,
    active: false,
    activeProvider: 'embedded',
    bypass: state.bypass,
    timeoutMs: 120000,
    templates: Object.fromEntries(Object.entries(state.templates).map(([id, t]) => [id, {
      args: [...t.args], defaultArgs: [...DEFAULTS[id]], isDefault: JSON.stringify(t.args) === JSON.stringify(DEFAULTS[id]),
      bypassArgs: [...t.bypassArgs], defaultBypassArgs: [...BYPASS_DEFAULTS[id]], bypassIsDefault: JSON.stringify(t.bypassArgs) === JSON.stringify(BYPASS_DEFAULTS[id]),
    }])),
  });
  return {
    state,
    cli: {
      detect: vi.fn(async () => ({ ok: true, clis: structuredClone(clis), detectedAt: 1 })),
      settings: vi.fn(async () => view()),
      select: vi.fn(async (id) => {
        state.selected = id;
        return { ok: true, settings: view() };
      }),
      setTemplate: vi.fn(async ({ id, args, bypass: b }) => {
        if (args.includes('--dangerously-skip-permissions')) {
          return { ok: false, code: 'invalid_template', message: 'The flag --dangerously-skip-permissions is not allowed.' };
        }
        state.templates[id][b ? 'bypassArgs' : 'args'] = [...args];
        return { ok: true, settings: view() };
      }),
      resetTemplate: vi.fn(async ({ id, bypass: b }) => {
        state.templates[id][b ? 'bypassArgs' : 'args'] = [...(b ? BYPASS_DEFAULTS : DEFAULTS)[id]];
        return { ok: true, settings: view() };
      }),
      bypass: vi.fn(async () => ({ bypass: state.bypass })),
      setBypass: vi.fn(async (enabled) => {
        state.bypass = enabled;
        return { ok: true, bypass: enabled };
      }),
      test: vi.fn(test ?? (async (id) => ({ ok: true, provider: id, model: 'Claude Code', text: 'OK', durationMs: 1800 }))),
    },
  };
}

let wrapper;
async function mountPane(props = {}) {
  wrapper = mount(LocalCliPane, { props, attachTo: document.body, global: { directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}
const row = (w, id) => w.find(`[data-cli-row="${id}"]`);
const input = (w) => w.find('[data-cli-template-input]');

describe('localCliModel helpers', () => {
  it('formats and parses an argument array, quoting arguments with spaces or empty ones', () => {
    const args = ['-p', '--tools', '', '--append-system-prompt', 'Be brief please'];
    const text = formatCliTemplate(args);
    expect(text).toBe('-p --tools "" --append-system-prompt "Be brief please"');
    expect(parseCliTemplate(text)).toEqual({ ok: true, args });
  });

  it('rejects an unclosed quote', () => {
    expect(parseCliTemplate('-p "oops')).toMatchObject({ ok: false });
  });

  it('labels the signed-in status without guessing', () => {
    expect(signedInLabel(true)).toBe('Signed in');
    expect(signedInLabel(false)).toBe('Not signed in');
    expect(signedInLabel('unknown')).toBe('Unknown');
    expect(signedInLabel(undefined)).toBe('Unknown');
  });
});

describe('LocalCliPane (LCLI-006)', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  describe('detected CLIs (FR-082)', () => {
    it('shows name, path, version and signed-in status from real detection', async () => {
      window.insight = makeBridge({ clis: [CLIS[0], CLIS[1], { ...CLIS[2], installed: true, path: '/bin/gemini', version: '0.9.0', signedIn: false }] });
      const w = await mountPane();
      expect(window.insight.cli.detect).toHaveBeenCalled();
      const claude = row(w, 'cli:claude');
      expect(claude.attributes('data-installed')).toBe('true');
      expect(claude.find('[data-cli-name]').text()).toBe('Claude Code');
      expect(claude.find('[data-cli-path]').text()).toBe('/usr/local/bin/claude');
      expect(claude.find('[data-cli-version]').text()).toContain('2.0.14');
      expect(claude.find('[data-cli-signin]').text()).toBe('Signed in');
      expect(row(w, 'cli:codex').find('[data-cli-signin]').text()).toBe('Unknown');
      expect(row(w, 'cli:gemini').find('[data-cli-signin]').text()).toBe('Not signed in');
      expect(claude.find('[data-cli-install]').exists()).toBe(false);
    });

    it('greys out a missing CLI, shows its install command and does not select it', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      const gemini = row(w, 'cli:gemini');
      expect(gemini.attributes('data-installed')).toBe('false');
      expect(gemini.attributes('aria-disabled')).toBe('true');
      expect(gemini.attributes('style')).toMatch(/opacity:\s*0\.5/);
      expect(gemini.find('[data-cli-install]').text()).toBe('npm i -g @google/gemini-cli');
      expect(gemini.find('[data-cli-signin]').exists()).toBe(false);
      expect(gemini.text()).toMatch(/not found/i);
      await gemini.trigger('click');
      await flushPromises();
      expect(window.insight.cli.select).not.toHaveBeenCalled();
      expect(row(w, 'cli:gemini').attributes('aria-checked')).toBe('false');
      expect(row(w, 'cli:claude').attributes('aria-checked')).toBe('true');
    });

    it('selects an installed CLI through main and emits the selection', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      expect(w.emitted('selected')?.at(-1)).toEqual([{ id: 'cli:claude', installed: true, displayName: 'Claude Code' }]);
      await row(w, 'cli:codex').trigger('click');
      await flushPromises();
      expect(window.insight.cli.select).toHaveBeenCalledWith('cli:codex');
      expect(row(w, 'cli:codex').attributes('aria-checked')).toBe('true');
      expect(w.emitted('selected').at(-1)).toEqual([{ id: 'cli:codex', installed: true, displayName: 'Codex' }]);
      expect(input(w).element.value).toBe('exec --skip-git-repo-check -');
    });
  });

  describe('command template (FR-083)', () => {
    it('shows the selected CLI’s template and saves an edit as an argument array', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      expect(input(w).element.value).toBe('-p --output-format json --tools ""');
      await input(w).setValue('-p --output-format json --tools "" --model "sonnet 4"');
      await w.find('[data-cli-template-save]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.setTemplate).toHaveBeenCalledWith({ id: 'cli:claude', args: ['-p', '--output-format', 'json', '--tools', '', '--model', 'sonnet 4'], bypass: false });
      expect(input(w).element.value).toBe('-p --output-format json --tools "" --model "sonnet 4"');
      expect(w.find('[data-cli-template-error]').exists()).toBe(false);
    });

    it('resets the template to the default', async () => {
      window.insight = makeBridge();
      window.insight.state.templates['cli:claude'].args = ['-p', '--verbose'];
      const w = await mountPane();
      expect(input(w).element.value).toBe('-p --verbose');
      await w.find('[data-cli-template-reset]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.resetTemplate).toHaveBeenCalledWith({ id: 'cli:claude', bypass: false });
      expect(input(w).element.value).toBe('-p --output-format json --tools ""');
    });

    it('shows main’s validation error for an invalid template', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      await input(w).setValue('-p --dangerously-skip-permissions');
      await w.find('[data-cli-template-save]').trigger('click');
      await flushPromises();
      expect(w.find('[data-cli-template-error]').text()).toContain('--dangerously-skip-permissions is not allowed');
    });

    it('shows a parse error without calling main for an unclosed quote', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      await input(w).setValue('-p "unclosed');
      await w.find('[data-cli-template-save]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.setTemplate).not.toHaveBeenCalled();
      expect(w.find('[data-cli-template-error]').text()).toMatch(/quote/i);
    });
  });

  describe('Test (guarded)', () => {
    it('runs the guarded test for the selected CLI and shows success with the parsed reply', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      await w.find('[data-cli-test]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.test).toHaveBeenCalledWith('cli:claude');
      const result = w.find('[data-cli-test-result]');
      expect(result.attributes('data-ok')).toBe('true');
      expect(result.text()).toContain('1.8 s');
      expect(result.text()).toContain('OK');
    });

    it('shows the error when the test fails', async () => {
      window.insight = makeBridge({ test: async () => ({ ok: false, code: 'cli_not_signed_in', message: 'Claude Code is not signed in.' }) });
      const w = await mountPane();
      await w.find('[data-cli-test]').trigger('click');
      await flushPromises();
      const result = w.find('[data-cli-test-result]');
      expect(result.attributes('data-ok')).toBe('false');
      expect(result.text()).toContain('Claude Code is not signed in.');
    });
  });

  describe('"Let the CLI read the repo directly (bypasses guardrails)" (FR-084)', () => {
    it('is present and off by default, with no warning', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      expect(w.text()).toContain('Let the CLI read the repo directly (bypasses guardrails)');
      const toggle = w.find('[data-cli-bypass-toggle]');
      expect(toggle.attributes('role')).toBe('switch');
      expect(toggle.attributes('aria-checked')).toBe('false');
      expect(w.find('[data-cli-bypass-warning]').exists()).toBe(false);
    });

    it('when turned on saves it and shows the yellow warning that guardrails are bypassed and every request is logged', async () => {
      window.insight = makeBridge();
      const w = await mountPane();
      await w.find('[data-cli-bypass-toggle]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.setBypass).toHaveBeenCalledWith(true);
      expect(w.find('[data-cli-bypass-toggle]').attributes('aria-checked')).toBe('true');
      const warning = w.find('[data-cli-bypass-warning]');
      expect(warning.exists()).toBe(true);
      expect(warning.attributes('style')).toContain('--om-tone-yellow-bg');
      expect(warning.text()).toMatch(/guardrails are bypassed/i);
      expect(warning.text()).toMatch(/every request is logged/i);
      expect(w.emitted('bypass').at(-1)).toEqual([true]);
      // The field now edits the bypass template, which is the one that runs.
      expect(input(w).element.value).toBe('-p --output-format json --tools Read,Grep,Glob');
      await input(w).setValue('-p --tools Read');
      await w.find('[data-cli-template-save]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.setTemplate).toHaveBeenCalledWith({ id: 'cli:claude', args: ['-p', '--tools', 'Read'], bypass: true });
      await w.find('[data-cli-template-reset]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.resetTemplate).toHaveBeenCalledWith({ id: 'cli:claude', bypass: true });
      expect(input(w).element.value).toBe('-p --output-format json --tools Read,Grep,Glob');
    });

    it('turns it back off', async () => {
      window.insight = makeBridge({ bypass: true });
      const w = await mountPane();
      expect(w.find('[data-cli-bypass-warning]').exists()).toBe(true);
      await w.find('[data-cli-bypass-toggle]').trigger('click');
      await flushPromises();
      expect(window.insight.cli.setBypass).toHaveBeenCalledWith(false);
      expect(w.find('[data-cli-bypass-warning]').exists()).toBe(false);
    });
  });

  it('has the yellow note that the CLI runs locally but sends prompts to its own provider', async () => {
    window.insight = makeBridge();
    const w = await mountPane();
    const note = w.find('[data-cli-note]');
    expect(note.attributes('style')).toContain('--om-tone-yellow-bg');
    expect(note.text()).toMatch(/runs locally but sends prompts to its own provider/i);
    expect(note.text()).toContain('Anthropic');
  });

  it('has no Prototype banner', async () => {
    window.insight = makeBridge();
    const w = await mountPane();
    expect(w.find('.om-prototype-banner').exists()).toBe(false);
    expect(w.text()).not.toMatch(/prototype/i);
  });
});
