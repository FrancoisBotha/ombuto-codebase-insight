// View-model helpers for Settings → LLM Provider → Local · Embedded and
// Local · Ollama (epic 10 FR-061, FR-067, FR-098, FR-099, NFR-017). Pure
// functions only; the panes call the data seam in data/insightData.js.

/** The privacy badge text per local provider (FR-067); mirrors PROVIDER_BADGES in main. */
const BADGES = Object.freeze({ embedded: 'Local · Embedded', ollama: 'Local · Ollama' });

/** FR-067: the title-bar badge for the active local provider (Embedded by default). */
export const localBadge = (provider) => BADGES[provider] ?? BADGES.embedded;

/**
 * Epic 11 (lifts NFR-017): what happens with a non-loopback Ollama endpoint. It
 * is accepted, but treated as a remote provider and routed through the guard.
 */
export const REMOTE_OLLAMA_NOTE =
  'This server is not on this machine, so it will be treated as a remote provider: requests send code off ' +
  'this machine, every request goes through the outbound guard (secrets, personal data and your deny-list), ' +
  'and the privacy badge shows Remote · Ollama.';

// URL.hostname keeps the brackets on IPv6 literals.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Classifies an Ollama endpoint as typed. 'loopback' stays on this machine,
 * 'remote' is allowed but guarded (REMOTE_OLLAMA_NOTE), and 'invalid' (empty or
 * not a URL) is left for main's own validation message. Same host rule as
 * main's validateOllamaEndpoint; main stays the authority.
 * @returns {'loopback'|'remote'|'invalid'}
 */
export function endpointKind(input) {
  const text = String(input ?? '').trim();
  if (text === '') return 'invalid';
  let url;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    return 'invalid';
  }
  if (!url.hostname) return 'invalid';
  return LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) ? 'loopback' : 'remote';
}

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

/** "2.0 GB" / "500 MB"; "—" when unknown. */
export function formatModelSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  return `${Math.round(bytes / MIB)} MB`;
}

/** FR-099: "Recommended for this machine" or "Not recommended (needs N GB RAM)". */
export function recommendationLabel(model) {
  if (model?.recommended) return 'Recommended for this machine';
  const gb = Math.ceil((Number(model?.minRamMb) || 0) / 1024);
  return `Not recommended (needs ${gb} GB RAM)`;
}

const BACKENDS = Object.freeze({ vulkan: 'GPU · Vulkan', cuda: 'GPU · CUDA', metal: 'GPU · Metal', cpu: 'CPU' });

/** FR-099: the runtime backend in use, or a note that it is detected on first load. */
export function backendLabel(backend) {
  if (backend && BACKENDS[backend]) return BACKENDS[backend];
  if (backend) return `GPU · ${backend}`;
  return 'Not loaded yet — detected when a model first loads';
}

const ERROR_PREFIX = Object.freeze({
  CHECKSUM_MISMATCH: 'Checksum check failed',
  NETWORK_ERROR: 'Network error',
  HTTP_ERROR: 'Download failed',
  INSECURE_REDIRECT: 'Download refused (insecure redirect)',
  NOT_IN_REGISTRY: 'Download refused',
  DOWNLOAD_FAILED: 'Download failed',
});

/** FR-061: a readable line for a failed download ({ code, message }). */
export function downloadErrorText(error) {
  const prefix = ERROR_PREFIX[error?.code];
  const message = typeof error?.message === 'string' ? error.message.trim() : '';
  if (prefix && message) return `${prefix}: ${message}`;
  if (message) return message;
  return prefix ? `${prefix}.` : 'Download failed.';
}

/** Whole-number download percentage, clamped to 0..100. */
export function progressPercent(received, total) {
  if (!Number.isFinite(received) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.floor((received / total) * 100)));
}
