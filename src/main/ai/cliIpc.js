// Handlers behind the epic 13 Local CLI IPC channels (LCLI-005): CLI
// detection (FR-082), the selected CLI, the command templates (FR-083), the
// "Let the CLI read the repo directly" setting (FR-084) and the test run of
// the selected CLI. Pure of Electron: main injects the provider settings
// store, the guarded send path, the detector and the existing provider flow,
// so unit tests drive the handlers with stubs. See src/shared/ipcChannels.js
// for the payloads.
//
// - Every handler validates its input first and answers { ok: false, code,
//   message } instead of throwing: an unknown CLI id is 'unknown_cli', a
//   template that is not an array of strings (or, for a bypass template, not
//   read-only per cliTemplates.validateBypassTemplate) is 'invalid_template',
//   any other malformed argument is 'bad_request'. Nothing is stored unless
//   all of it is valid.
// - Activating a CLI is not done here: it is the existing "Use this provider"
//   flow, PROVIDER_SETTINGS_SET { activeProvider: 'cli:<name>' }, which
//   updates the badge and pushes the privacy mode. While a CLI is the active
//   provider, selecting another CLI goes through that same flow (injected as
//   setProviderSettings), so the active CLI is always the selected one.
// - The test run goes through guardedSend.testCli, the one module that builds
//   CLI providers: guardrails on, a fixed trivial prompt, one at a time.
// - Detection is cached; { refresh: true } re-runs it.
import { CLI_PROVIDER_IDS, DEFAULT_CLI_TEMPLATES, DEFAULT_CLI_BYPASS_TEMPLATES, isCliProviderId } from './providers/cli/cliTemplates.js';
import { CLI_TEST_PROMPT } from './guard/guardedSend.js';

export { CLI_TEST_PROMPT };

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const messageOf = (err) => (err instanceof Error ? err.message || String(err) : String(err));
const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

/** 'cli:claude' or 'claude' → 'cli:claude'; anything else → null. */
export function toCliProviderId(value) {
  if (typeof value !== 'string') return null;
  const id = value.startsWith('cli:') ? value : `cli:${value}`;
  return isCliProviderId(id) ? id : null;
}

const unknownCli = (value) =>
  fail('unknown_cli', `The CLI must be one of ${CLI_PROVIDER_IDS.join(', ')}.`, { id: typeof value === 'string' ? value : null });

/**
 * @param {object} deps
 * @param {object} deps.providerSettings  from createProviderSettingsStore
 * @param {ReturnType<import('./guard/guardedSend.js').createGuardedSend> | null} deps.guardedSend  runs the test
 * @param {() => Promise<object[]>} deps.detectClis  cliDetect.detectClis, bound to the key store
 * @param {(patch: {activeProvider: string}) => object} [deps.setProviderSettings]
 *        the existing provider flow (aiHandlers.setProviderSettings), used when the selection changes the active CLI
 * @param {() => object} [deps.privacyMode]  the current privacy mode (aiHandlers.privacyMode)
 * @param {(mode: object) => void} [deps.notifyPrivacyMode]  called when a bypass change changes the privacy mode
 * @param {() => number} [deps.now]  clock, unix milliseconds
 */
export function createCliHandlers({
  providerSettings,
  guardedSend = null,
  detectClis,
  setProviderSettings = null,
  privacyMode = null,
  notifyPrivacyMode = null,
  now = () => Date.now(),
} = {}) {
  if (!providerSettings || typeof providerSettings.getCliConfig !== 'function') {
    throw new TypeError('createCliHandlers needs the provider settings store');
  }
  if (typeof detectClis !== 'function') throw new TypeError('createCliHandlers needs detectClis()');

  let detected = null; // { clis, detectedAt }
  let detecting = null; // the running detection, shared by concurrent callers
  let testing = false;

  const activeCli = () => {
    const active = providerSettings.getActiveProvider();
    return isCliProviderId(active) ? active : null;
  };

  function templatesView() {
    return Object.fromEntries(
      CLI_PROVIDER_IDS.map((id) => {
        return [
          id,
          {
            args: providerSettings.getCliTemplate(id),
            defaultArgs: [...DEFAULT_CLI_TEMPLATES[id]],
            isDefault: providerSettings.isCliTemplateDefault(id),
            bypassArgs: providerSettings.getCliBypassTemplate(id),
            defaultBypassArgs: [...DEFAULT_CLI_BYPASS_TEMPLATES[id]],
            bypassIsDefault: providerSettings.isCliBypassTemplateDefault(id),
          },
        ];
      }),
    );
  }

  /** CLI_SETTINGS_GET: { selected, active, activeProvider, bypass, timeoutMs, templates }. */
  function settingsView() {
    const active = activeCli();
    return {
      selected: active ?? providerSettings.getSelectedCli(),
      active: active !== null,
      activeProvider: providerSettings.getActiveProvider(),
      bypass: providerSettings.getCliBypassGuard(),
      timeoutMs: providerSettings.getCliTimeoutMs(),
      templates: templatesView(),
    };
  }

  const modeKey = () => {
    if (typeof privacyMode !== 'function') return null;
    try {
      return JSON.stringify(privacyMode());
    } catch {
      return null;
    }
  };

  /** Runs a settings change and calls notifyPrivacyMode when it changed the privacy mode. */
  function watchingMode(change) {
    const before = modeKey();
    const result = change();
    if (typeof notifyPrivacyMode === 'function' && result?.ok !== false) {
      const after = modeKey();
      if (after !== null && after !== before) {
        try {
          notifyPrivacyMode(JSON.parse(after));
        } catch {
          // a closed window must not fail the settings change
        }
      }
    }
    return result;
  }

  /** Validates the { id, bypass? } part of a template request; a failure or { id, bypass }. */
  function checkTemplateTarget(request) {
    if (!isPlainObject(request)) return fail('bad_request', 'The template request must be an object with the CLI id.');
    const id = toCliProviderId(request.id);
    if (!id) return unknownCli(request.id);
    if (request.bypass !== undefined && typeof request.bypass !== 'boolean') return fail('bad_request', '"bypass" must be true or false.');
    return { ok: true, id, bypass: request.bypass === true };
  }

  return {
    /**
     * CLI_DETECT ({ refresh? }) → { ok: true, clis: [{ id ('cli:claude'), cliId ('claude'), displayName,
     * installed, path, version, signedIn (true|'unknown'), installCommand }], detectedAt } | a failure.
     * Cached; refresh re-runs the detection. Never throws.
     */
    async detect(options) {
      if (options !== undefined && options !== null && !isPlainObject(options)) return fail('bad_request', 'The detection options must be an object.');
      const refresh = options?.refresh;
      if (refresh !== undefined && typeof refresh !== 'boolean') return fail('bad_request', '"refresh" must be true or false.');
      if (detected && refresh !== true) return { ok: true, ...detected };
      if (!detecting) {
        detecting = (async () => {
          const list = await detectClis();
          const clis = (Array.isArray(list) ? list : [])
            .filter((c) => toCliProviderId(c?.id))
            .map((c) => ({ ...c, id: toCliProviderId(c.id), cliId: toCliProviderId(c.id).slice(4) }));
          clis.sort((a, b) => CLI_PROVIDER_IDS.indexOf(a.id) - CLI_PROVIDER_IDS.indexOf(b.id));
          detected = { clis, detectedAt: now() };
          return detected;
        })().finally(() => {
          detecting = null;
        });
      }
      try {
        return { ok: true, ...(await detecting) };
      } catch (err) {
        return fail('detect_failed', `The local CLIs could not be detected: ${messageOf(err)}`);
      }
    },

    getSettings: settingsView,

    /**
     * CLI_SELECT (id: 'cli:claude' | 'claude' | ...) → { ok: true, settings } | a failure. While a CLI is
     * the active provider the new one is activated through the existing provider flow.
     */
    selectCli(value) {
      const id = toCliProviderId(value);
      if (!id) return unknownCli(value);
      try {
        providerSettings.setSelectedCli(id);
        if (activeCli() !== null && activeCli() !== id) {
          if (typeof setProviderSettings !== 'function') return fail('provider_unavailable', 'The provider settings cannot be changed here.');
          const switched = setProviderSettings({ activeProvider: id });
          if (switched?.ok === false) return switched;
        }
      } catch (err) {
        return fail('bad_request', messageOf(err));
      }
      return { ok: true, settings: settingsView() };
    },

    /**
     * CLI_TEMPLATE_SET ({ id, args: string[], bypass?: boolean }) → { ok: true, settings } | a failure.
     * args must be an argument array of strings; a bypass template must also enable read-only tools only.
     */
    setTemplate(request) {
      const target = checkTemplateTarget(request);
      if (!target.ok) return target;
      if (!Array.isArray(request.args)) {
        return fail('invalid_template', 'A CLI command template must be an array of arguments, not a shell string.');
      }
      try {
        if (target.bypass) providerSettings.setCliBypassTemplate(target.id, request.args);
        else providerSettings.setCliTemplate(target.id, request.args);
      } catch (err) {
        return fail('invalid_template', messageOf(err));
      }
      return { ok: true, settings: settingsView() };
    },

    /** CLI_TEMPLATE_RESET ({ id, bypass?: boolean }) → { ok: true, settings } | a failure. */
    resetTemplate(request) {
      const target = checkTemplateTarget(request);
      if (!target.ok) return target;
      try {
        if (target.bypass) providerSettings.resetCliBypassTemplate(target.id);
        else providerSettings.resetCliTemplate(target.id);
      } catch (err) {
        return fail('bad_request', messageOf(err));
      }
      return { ok: true, settings: settingsView() };
    },

    /** CLI_BYPASS_GET → { bypass }. */
    getBypass: () => ({ bypass: providerSettings.getCliBypassGuard() }),

    /** CLI_BYPASS_SET (enabled: boolean) → { ok: true, bypass } | a failure; pushes the privacy mode when it changes. */
    setBypass(enabled) {
      if (typeof enabled !== 'boolean') return fail('bad_request', '"Let the CLI read the repo directly" must be true or false.');
      return watchingMode(() => {
        try {
          return { ok: true, bypass: providerSettings.setCliBypassGuard(enabled) };
        } catch (err) {
          return fail('bad_request', messageOf(err));
        }
      });
    },

    /**
     * CLI_TEST (id?) → { ok: true, provider, model, text, durationMs } | { ok: false, code, message, provider? }.
     * Runs the given (default: the selected) CLI once with a trivial prompt and guardrails on. Never throws.
     */
    async testCli(value) {
      const id = value === undefined ? activeCli() ?? providerSettings.getSelectedCli() : toCliProviderId(value);
      if (!id) return unknownCli(value);
      if (!guardedSend || typeof guardedSend.testCli !== 'function') {
        return fail('cli_unavailable', 'Local CLI providers are not available.');
      }
      if (testing) return fail('busy', 'A CLI test is already running.');
      testing = true;
      try {
        return { ok: true, ...(await guardedSend.testCli({ id })) };
      } catch (err) {
        return fail(typeof err?.code === 'string' ? err.code : 'cli_test_failed', messageOf(err), { provider: id });
      } finally {
        testing = false;
      }
    },
  };
}

