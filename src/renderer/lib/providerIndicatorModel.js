// The title-bar provider indicator (epic 21 HELP-011, FR-149). A pure function
// over main's privacy mode (PRIVACY_MODE_GET / PRIVACY_MODE_EVENT: { mode,
// label, remote, provider, model, readiness, bypass? }) and, for the details
// tooltip, the provider settings (PROVIDER_SETTINGS_GET: the Ollama endpoint,
// OpenRouter routing and data collection).
//
// Label: method · provider · model, e.g. "Local · Embedded · Qwen2.5-Coder 3B",
// "Local · Ollama · llama3.1:8b", "OpenRouter · anthropic/claude-sonnet",
// "Direct API · Anthropic · claude-sonnet", "Local CLI · Claude Code". A long
// model name is truncated in the title bar; the tooltip has it in full.
// The indicator is display only: nothing here switches providers.
import { PRIVACY_MODES, privacyBadge, privacyPanels } from './privacyModel.js';

const M = PRIVACY_MODES;

/** The longest model name the title bar shows before truncating with "…". */
export const MODEL_DISPLAY_MAX = 28;

/** Main's readiness states (PROVIDER_READINESS in src/main/ai/aiIpc.js), plus 'unknown' before it answers. */
export const READINESS = Object.freeze({
  READY: 'ready',
  NOT_CONFIGURED: 'not_configured',
  MODEL_MISSING: 'model_missing',
  UNREACHABLE: 'unreachable',
  DOWNLOADING: 'downloading',
  UNKNOWN: 'unknown',
});

const R = READINESS;

/** The readiness dot: ready mint, downloading blue, not configured / model missing yellow, unreachable danger. */
export const READINESS_COLORS = Object.freeze({
  [R.READY]: 'var(--om-mint)',
  [R.DOWNLOADING]: 'var(--om-blue)',
  [R.NOT_CONFIGURED]: 'var(--om-tone-yellow-fg)',
  [R.MODEL_MISSING]: 'var(--om-tone-yellow-fg)',
  [R.UNREACHABLE]: 'var(--om-danger)',
  [R.UNKNOWN]: 'rgba(255,255,255,.45)',
});

const READINESS_LABELS = Object.freeze({
  [R.READY]: 'Ready',
  [R.DOWNLOADING]: 'Downloading the model',
  [R.NOT_CONFIGURED]: 'Not configured: set it up in Settings → LLM',
  [R.UNREACHABLE]: 'Unreachable',
  [R.UNKNOWN]: 'Checking…',
});

const DIRECT_NAMES = Object.freeze({ anthropic: 'Anthropic', openai: 'OpenAI' });

const SORT_NAMES = Object.freeze({ price: 'lowest price', throughput: 'highest throughput', latency: 'lowest latency' });

const GUARD_TEXT = Object.freeze({
  local: 'Not needed: nothing leaves this machine',
  guarded: 'On: every request passes the outbound guard and is logged in "What was sent"',
  guard_bypassed:
    'Guard bypassed: the CLI reads the repository directly, so the outbound guard does not check what it sends. Each request is logged as "bypassed" in "What was sent".',
  codemap:
    'Guard bypassed while the code map runs: the CLI reads the repository directly, so the outbound guard does not check what it sends. The run is logged as "bypassed" in "What was sent".',
});

const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** { text, truncated }: the name cut to max characters (ending in "…") when longer. */
export function truncateModel(name, max = MODEL_DISPLAY_MAX) {
  const full = text(name);
  if (full.length <= max) return { text: full, truncated: false };
  return { text: `${full.slice(0, Math.max(1, max - 1)).trimEnd()}…`, truncated: true };
}

function readinessOf(mode, readiness) {
  const value = Object.values(R).includes(readiness) ? readiness : R.UNKNOWN;
  let label = READINESS_LABELS[value];
  const ollama = mode === M.LOCAL_OLLAMA || mode === M.REMOTE_OLLAMA;
  if (value === R.MODEL_MISSING) {
    if (mode === M.LOCAL_EMBEDDED) label = 'Model not downloaded';
    else if (ollama) label = 'Model not available on the Ollama server';
    else label = 'Model missing';
  }
  if (value === R.UNREACHABLE && ollama) label = 'Unreachable: the Ollama server did not answer';
  if (value === R.NOT_CONFIGURED && mode === M.LOCAL_CLI) label = 'Not configured: the CLI was not found on this machine';
  return { readiness: value, readinessLabel: label, dotColor: READINESS_COLORS[value] };
}

function prefixOf(badge, privacyMode) {
  if (badge.mode === M.DIRECT) {
    const provider = text(privacyMode?.provider);
    if (!provider) return badge.label;
    return `${badge.label} · ${DIRECT_NAMES[provider] ?? provider}`;
  }
  return badge.label;
}

function routingText(privacyMode, openRouter) {
  const allowed = Array.isArray(openRouter?.allowedProviders) ? openRouter.allowedProviders.filter((p) => text(p)) : null;
  let base;
  if (allowed && allowed.length === 1) base = `Pinned to ${allowed[0]}`;
  else if (allowed && allowed.length > 1) base = `Limited to ${allowed.join(', ')}`;
  else if (!allowed && text(privacyMode?.provider)) base = `Pinned to ${text(privacyMode.provider)}`;
  else base = 'OpenRouter picks the provider';
  const routing = openRouter?.routing ?? {};
  const parts = [base];
  if (SORT_NAMES[routing.sort]) parts.push(`sorted by ${SORT_NAMES[routing.sort]}`);
  if (routing.allowFallbacks === false) parts.push('no fallbacks');
  return parts.join(', ');
}

function dataCollectionText(openRouter) {
  const value = openRouter?.routing?.dataCollection;
  if (value === 'deny') return 'Denied: providers that store or train on prompts are excluded';
  if (value === 'allow') return 'Allowed: providers may store or train on prompts';
  return '';
}

// "the embedded model…" → "The embedded model…"; host names ("openrouter.ai…") stay as they are.
const capitalise = (s) => (/^the /.test(s) ? `T${s.slice(1)}` : s);

/**
 * The indicator for a privacy mode:
 * { mode, remote, label, prefix, model, modelText, truncated, readiness, readinessLabel, dotColor,
 *   icon, iconColor, guard: { state, label, text }, bypassed, localOnly, localOnlyLabel,
 *   details: [{ key, label, value }] }. localOnly while "Local LLM only" is on (epic 43).
 * details keys: model (the full name), status, destination, endpoint (Ollama), routing and
 * dataCollection (OpenRouter), guard.
 * @param {object} privacyMode  main's privacy mode, or one derived from the store before it answers
 * @param {{ settings?: object, codemapRunning?: boolean }} [options]  the provider settings
 *        (PROVIDER_SETTINGS_GET), when read; codemapRunning while a code map run is going (epic 26 FR-163)
 */
export function providerIndicator(privacyMode, { settings = null, codemapRunning = false } = {}) {
  const badge = privacyBadge(privacyMode, { codemapRunning });
  const mode = badge.mode;
  const prefix = prefixOf(badge, privacyMode);
  // A CLI's label already names it ("Local CLI · Codex"); its model is that name.
  const model = mode === M.LOCAL_CLI ? '' : text(privacyMode?.model);
  const { text: modelText, truncated } = truncateModel(model);
  const label = model ? `${prefix} · ${model}` : prefix;
  const ready = readinessOf(mode, privacyMode?.readiness);

  const endpoint = text(settings?.ollama?.endpoint);
  const isOllama = mode === M.LOCAL_OLLAMA || mode === M.REMOTE_OLLAMA;
  const panels = privacyPanels(privacyMode, { endpoint: isOllama ? endpoint : undefined });

  const details = [];
  if (model) details.push({ key: 'model', label: 'Model', value: model });
  details.push({ key: 'status', label: 'Status', value: ready.readinessLabel });
  details.push({ key: 'destination', label: 'Data goes to', value: capitalise(panels.dest) });
  if (isOllama && endpoint) details.push({ key: 'endpoint', label: 'Endpoint', value: endpoint });
  if (mode === M.OPENROUTER) {
    const openRouter = settings?.openRouter ?? null;
    details.push({ key: 'routing', label: 'Routing', value: routingText(privacyMode, openRouter) });
    const collection = dataCollectionText(openRouter);
    if (collection) details.push({ key: 'dataCollection', label: 'Data collection', value: collection });
  }
  const guard = {
    state: badge.state,
    label: badge.bypassed ? badge.stateLabel : badge.state === 'local' ? 'Not needed' : 'On',
    text: badge.codemap ? GUARD_TEXT.codemap : GUARD_TEXT[badge.state],
  };
  details.push({ key: 'guard', label: 'Guard', value: guard.text });

  return {
    mode,
    remote: badge.remote,
    label,
    prefix,
    model,
    modelText,
    truncated,
    ...ready,
    icon: badge.icon,
    iconColor: badge.color,
    guard,
    bypassed: badge.bypassed,
    // "Local LLM only" (epic 43 LOCLLM-002): the title bar shows a "Local only" chip.
    localOnly: badge.localOnly,
    localOnlyLabel: badge.localOnlyLabel,
    details,
  };
}
