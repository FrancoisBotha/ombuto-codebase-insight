// View-model helpers for Settings → LLM Provider → OpenRouter and Direct API,
// and the Outbound Guard section (epic 11 FR-068, FR-069, FR-072, FR-073).
// Pure functions only; the panes call the data seam in data/insightData.js.
// API keys never pass through here (NFR-020).

/** The guard checks, in display order, with their labels and descriptions (FR-071). */
export const GUARD_CHECKS = Object.freeze([
  Object.freeze({ id: 'secrets', label: 'Secrets', description: 'API keys, tokens and private keys (the secret-scan rules)' }),
  Object.freeze({ id: 'pii', label: 'Personal data', description: 'Emails, phone numbers, IP addresses, and checksum-valid ID and card numbers' }),
  Object.freeze({ id: 'denyList', label: 'Deny-list', description: 'Your terms and paths below' }),
]);

/** FR-072: the per-check actions, in display order; mirrors GUARD_ACTIONS in main. */
export const GUARD_ACTIONS = Object.freeze(['off', 'warn', 'redact', 'block']);

export const GUARD_ACTION_LABELS = Object.freeze({ off: 'Off', warn: 'Warn', redact: 'Redact', block: 'Block' });

/** FR-072 defaults (redact secrets, warn PII, block deny-list); mirrors DEFAULT_GUARD_ACTIONS in main. */
export const DEFAULT_GUARD_SETTINGS = Object.freeze({
  actions: Object.freeze({ secrets: 'redact', pii: 'warn', denyList: 'block' }),
  denyTerms: Object.freeze([]),
  denyPaths: Object.freeze([]),
  keepFullSentText: false,
});

const stringList = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);

/** The guard settings from main, with each missing or bad field set to its default. */
export function normalizeGuardSettings(settings) {
  const s = settings && typeof settings === 'object' ? settings : {};
  const actions = {};
  for (const { id } of GUARD_CHECKS) {
    const a = s.actions?.[id];
    actions[id] = GUARD_ACTIONS.includes(a) ? a : DEFAULT_GUARD_SETTINGS.actions[id];
  }
  return {
    actions,
    denyTerms: stringList(s.denyTerms),
    denyPaths: stringList(s.denyPaths),
    keepFullSentText: s.keepFullSentText === true,
  };
}

/** The list with the trimmed text appended, or null when it is blank or already there. */
export function addListItem(list, text) {
  const item = String(text ?? '').trim();
  if (item === '' || list.includes(item)) return null;
  return [...list, item];
}

/** The list without the item. */
export const removeListItem = (list, item) => list.filter((x) => x !== item);

/** The Direct API providers (FR-069); ids match main's DIRECT_PROVIDERS and key providers. */
export const DIRECT_PROVIDERS = Object.freeze([
  Object.freeze({ id: 'anthropic', label: 'Anthropic', host: 'api.anthropic.com', keyHint: 'sk-ant-…' }),
  Object.freeze({ id: 'openai', label: 'OpenAI', host: 'api.openai.com', keyHint: 'sk-…' }),
]);

/** OpenRouter routing sort orders (FR-068); '' is OpenRouter's default load balancing. */
export const OPENROUTER_SORTS = Object.freeze([
  ['', 'Default load balancing'],
  ['price', 'Lowest price'],
  ['throughput', 'Highest throughput'],
  ['latency', 'Lowest latency'],
]);

const isFree = (m) => m?.pricing?.promptPerMillion === 0 && m?.pricing?.completionPerMillion === 0;
const totalPrice = (m) => {
  const p = m?.pricing?.promptPerMillion, c = m?.pricing?.completionPerMillion;
  return Number.isFinite(p) && Number.isFinite(c) ? p + c : Infinity;
};
const money = (n) => '$' + (n >= 100 ? n.toFixed(0) : n.toFixed(2));

/** "Free", "$3.00 / $15.00" (per 1M tokens in / out), or "—" when unknown. */
export function formatModelPrice(model) {
  if (isFree(model)) return 'Free';
  const p = model?.pricing?.promptPerMillion, c = model?.pricing?.completionPerMillion;
  if (!Number.isFinite(p) || !Number.isFinite(c)) return '—';
  return `${money(p)} / ${money(c)}`;
}

/** "128K", "1M"; '' when unknown. */
export function formatContextLength(n) {
  if (!Number.isFinite(n) || n <= 0) return '';
  if (n >= 1000000) return `${Math.round(n / 1048576) || 1}M`;
  return `${Math.round(n / 1000)}K`;
}

/** True for a free OpenRouter model. */
export const isFreeModel = isFree;

/**
 * The model picker list: filtered by a case-insensitive search over id and
 * name, optionally free models only, then sorted (name | price | context).
 */
export function filterOpenRouterModels(models, { query = '', filter = 'all', sort = 'name' } = {}) {
  const q = String(query).trim().toLowerCase();
  let list = (Array.isArray(models) ? models : []).filter((m) => m && typeof m.id === 'string');
  if (q) list = list.filter((m) => (m.id + ' ' + (m.name || '')).toLowerCase().includes(q));
  if (filter === 'free') list = list.filter(isFree);
  const key = {
    name: (m) => String(m.name || m.id).toLowerCase(),
    price: totalPrice,
    context: (m) => (Number.isFinite(m.contextLength) ? -m.contextLength : Infinity),
  }[sort] ?? ((m) => String(m.name || m.id).toLowerCase());
  return [...list].sort((a, b) => {
    const x = key(a), y = key(b);
    if (x < y) return -1;
    if (x > y) return 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** The vendor part of an OpenRouter model id ("anthropic/claude…" → "anthropic"). */
export const vendorOf = (id) => String(id ?? '').split('/')[0] || '';

const CLI_IDS = Object.freeze(['claude', 'codex', 'gemini']);

/** Main's active provider → the Settings LLM tab family ('local' | 'openrouter' | 'cloud' | 'cli'). */
export function tabForActiveProvider(active) {
  if (active === 'openrouter') return 'openrouter';
  if (active === 'direct') return 'cloud';
  if (typeof active === 'string' && active.startsWith('cli:')) return 'cli';
  return 'local';
}

/**
 * A remote Settings tab → main's active provider id, or null for a tab main doesn't select.
 * The Local CLI tab needs the CLI ('claude' or 'cli:claude', ...): 'cli:<name>' (epic 13).
 */
export function activeProviderForTab(tab, cli) {
  if (tab === 'openrouter') return 'openrouter';
  if (tab === 'cloud') return 'direct';
  if (tab === 'cli') {
    const name = typeof cli === 'string' ? cli.replace(/^cli:/, '') : '';
    return CLI_IDS.includes(name) ? `cli:${name}` : null;
  }
  return null;
}
