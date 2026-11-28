// Privacy badge and Settings "Sent per request" / "Never sent" panels
// (epic 11 GUARD-007, FR-075). Pure functions over main's privacy mode
// (PRIVACY_MODE_GET / PRIVACY_MODE_EVENT: { mode, label, remote, provider,
// model }). The panels describe what the Ask path really sends: the question
// and the retrieved snippets (path, blob and line range) in the prompt — after
// the outbound guard for any remote mode — and never the API keys, the whole
// repository or the git history.

/** The modes main reports; mirrors PRIVACY_MODES in src/main/ai/aiIpc.js. */
export const PRIVACY_MODES = Object.freeze({
  LOCAL_EMBEDDED: 'local_embedded',
  LOCAL_OLLAMA: 'local_ollama',
  OPENROUTER: 'openrouter',
  DIRECT: 'direct',
  REMOTE_OLLAMA: 'remote_ollama',
  LOCAL_CLI: 'local_cli',
});

const M = PRIVACY_MODES;
const KNOWN = new Set(Object.values(M));
// A local CLI (epic 13) runs here but sends prompts to its own provider.
const REMOTE = new Set([M.OPENROUTER, M.DIRECT, M.REMOTE_OLLAMA, M.LOCAL_CLI]);

const LABELS = Object.freeze({
  [M.LOCAL_EMBEDDED]: 'Local · Embedded',
  [M.LOCAL_OLLAMA]: 'Local · Ollama',
  [M.OPENROUTER]: 'OpenRouter',
  [M.DIRECT]: 'Direct API',
  [M.REMOTE_OLLAMA]: 'Remote · Ollama',
  [M.LOCAL_CLI]: 'Local CLI',
});

const LOCAL_TITLE = 'All analysis and LLM calls run on this machine';
const REMOTE_TITLE = 'Questions go to a remote model after the outbound guard checks them; see "What was sent" in Settings';

/** The badge state while "Let the CLI read the repo directly" is on (epic 13 FR-084). */
export const GUARD_BYPASSED_LABEL = 'Guard bypassed';
const BYPASSED_TITLE = 'Guard bypassed: the CLI reads the repository directly with read-only tools, so the outbound guard does not check what it sends. Each request is logged as "bypassed" in "What was sent".';

/** The badge state while a code map run is going (epic 26 FR-163), whatever the active provider. */
export const CODEMAP_BYPASSED_LABEL = 'Guard bypassed · Code Map';
const CODEMAP_TITLE = 'Guard bypassed · Code Map: a code map run is going. The CLI reads the repository directly with read-only tools, so the outbound guard does not check what it sends. The run is logged as "bypassed" in "What was sent".';

/** The badge chip while "Local LLM only" is on (epic 43 §4, LOCLLM-002). */
export const LOCAL_ONLY_LABEL = 'Local only';
const LOCAL_ONLY_TITLE = 'Local LLM only is on: no request is sent to an external LLM service. OpenRouter, Direct API, Local CLI and remote Ollama are turned off in Settings → LLM Provider.';

/**
 * The title-bar badge for a privacy mode: { mode, label, remote, icon, color, title,
 * state, stateLabel, bypassed, codemap, localOnly, localOnlyLabel }. state is 'local' | 'guarded' | 'guard_bypassed';
 * 'guard_bypassed' (yellow) for a local CLI with bypass on (stateLabel "Guard bypassed"),
 * and while a code map run is going (stateLabel "Guard bypassed · Code Map", codemap true).
 * localOnly while main reports "Local LLM only" on (privacyMode.localLlmOnly, epic 43):
 * localOnlyLabel is then "Local only" and the title says so.
 * @param {object} privacyMode  main's privacy mode
 * @param {{codemapRunning?: boolean}} [options]  codemapRunning: a code map CLI run is going
 */
export function privacyBadge(privacyMode, { codemapRunning = false } = {}) {
  const mode = KNOWN.has(privacyMode?.mode) ? privacyMode.mode : M.LOCAL_EMBEDDED;
  const remote = REMOTE.has(mode);
  // A CLI's label names it ("Local CLI · Codex"): main's label is used as-is.
  const cliLabel = mode === M.LOCAL_CLI && typeof privacyMode?.label === 'string' && privacyMode.label ? privacyMode.label : null;
  const codemap = codemapRunning === true;
  const bypassed = codemap || (mode === M.LOCAL_CLI && privacyMode?.bypass === true);
  let state = remote ? 'guarded' : 'local';
  if (bypassed) state = 'guard_bypassed';
  let icon = remote ? 'shield-sync-outline' : 'shield-lock-outline';
  if (bypassed) icon = 'shield-off-outline';
  let title = remote ? REMOTE_TITLE : LOCAL_TITLE;
  if (bypassed) title = codemap ? CODEMAP_TITLE : BYPASSED_TITLE;
  let stateLabel = '';
  if (bypassed) stateLabel = codemap ? CODEMAP_BYPASSED_LABEL : GUARD_BYPASSED_LABEL;
  const localOnly = privacyMode?.localLlmOnly === true;
  if (localOnly) title = `${LOCAL_ONLY_TITLE} ${title}`;
  return {
    mode,
    label: cliLabel ?? LABELS[mode],
    remote,
    icon,
    color: remote || bypassed ? 'var(--om-tone-yellow-fg)' : 'var(--om-mint)',
    title,
    state,
    stateLabel,
    bypassed,
    codemap,
    localOnly,
    localOnlyLabel: localOnly ? LOCAL_ONLY_LABEL : '',
  };
}

const STORE_MODES = Object.freeze({ openrouter: M.OPENROUTER, cloud: M.DIRECT, cli: M.LOCAL_CLI });

/**
 * The active privacy mode: main's (state.privacyMode) when it has answered,
 * otherwise derived from the store's provider fields (llm, localProvider).
 */
export function privacyModeFromState(state) {
  const fromMain = state?.privacyMode;
  if (fromMain && KNOWN.has(fromMain.mode)) return fromMain;
  const mode = STORE_MODES[state?.llm] ?? (state?.localProvider === 'ollama' ? M.LOCAL_OLLAMA : M.LOCAL_EMBEDDED);
  return { mode, label: LABELS[mode], remote: REMOTE.has(mode), provider: null, model: null };
}

const DIRECT_HOSTS = Object.freeze({ anthropic: 'api.anthropic.com', openai: 'api.openai.com' });

const SENT_LOCAL = ['Your question', 'Retrieved snippets from the indexed repository, with file path and line range'];
const SENT_REMOTE = [
  'Your question',
  'Retrieved snippets (file path, blob and line range), after the outbound guard',
  'Secrets, personal data and deny-listed terms are redacted, warned about or blocked per your guard settings',
  'Each request is logged in "What was sent"',
];
const NEVER_COMMON = ['The full repository or any file not retrieved for the question', 'Git history and commit messages', 'Files matching ignored paths'];
const NEVER_LOCAL = ['Anything over the network: the model runs on this machine', ...NEVER_COMMON];
const NEVER_REMOTE = ['API keys: they stay in the OS keychain and are added in the main process only', ...NEVER_COMMON];
// A local CLI with "Let the CLI read the repo directly (bypasses guardrails)" on (epic 13 FR-084).
const SENT_CLI_BYPASS = [
  'Your question',
  'Retrieved snippets (file path, blob and line range), not checked by the outbound guard',
  'Any file in this repository the CLI chooses to read with its read-only tools',
  'Guardrails are bypassed: each request is logged in "What was sent" as bypassed',
];
const NEVER_CLI_BYPASS = [
  'API keys from this app’s key store: the CLI uses its own login and never inherits them',
  'Write access: the CLI gets read-only tools only',
];

function hostOf(endpoint) {
  const text = typeof endpoint === 'string' ? endpoint.trim() : '';
  if (!text) return '';
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`).host;
  } catch {
    return text;
  }
}

/**
 * The Settings panels for a privacy mode: { sent, dest, never }.
 * @param {object} privacyMode  main's { mode, provider, model }
 * @param {{ endpoint?: string, askBeforeEachRequest?: boolean, bypass?: boolean }} [options]  from the provider
 *        settings; bypass (a local CLI only) overrides the mode's own bypass flag
 */
export function privacyPanels(privacyMode, { endpoint, askBeforeEachRequest = false, bypass } = {}) {
  const mode = KNOWN.has(privacyMode?.mode) ? privacyMode.mode : M.LOCAL_EMBEDDED;
  const model = typeof privacyMode?.model === 'string' && privacyMode.model ? privacyMode.model : '';
  const via = model ? ` → ${model}` : '';
  if (mode === M.LOCAL_CLI && (typeof bypass === 'boolean' ? bypass : privacyMode?.bypass === true)) {
    return {
      sent: [...SENT_CLI_BYPASS],
      dest: `${model || 'the CLI'}'s own provider, under your existing CLI login — guardrails bypassed`,
      never: [...NEVER_CLI_BYPASS],
    };
  }
  if (mode === M.LOCAL_EMBEDDED) {
    return { sent: [...SENT_LOCAL], dest: 'the embedded model in this app — never leaves this machine', never: [...NEVER_LOCAL] };
  }
  if (mode === M.LOCAL_OLLAMA) {
    return { sent: [...SENT_LOCAL], dest: 'the Ollama server on this machine — never leaves this machine', never: [...NEVER_LOCAL] };
  }
  const sent = [...SENT_REMOTE];
  let dest;
  if (mode === M.LOCAL_CLI) dest = `${model || 'the CLI'}'s own provider, under your existing CLI login`;
  else if (mode === M.OPENROUTER) dest = `openrouter.ai over TLS${via}`;
  else if (mode === M.DIRECT) {
    dest = `${DIRECT_HOSTS[privacyMode?.provider] ?? DIRECT_HOSTS.anthropic} over TLS${via}`;
    if (askBeforeEachRequest === true) sent.push('Sent only after you approve the exact payload');
  } else {
    const host = hostOf(endpoint);
    dest = `the remote Ollama server${host ? ` at ${host}` : ''}${via} — through the outbound guard`;
  }
  return { sent, dest, never: [...NEVER_REMOTE] };
}
