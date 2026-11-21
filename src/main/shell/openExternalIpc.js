// IPC handler for shell:openExternal (MDPRV-002, epic 28 FR-172). The
// Markdown preview opens external links in the system browser / mail client
// through this, and only this, path. It is deliberately narrow: the argument
// must be a string that parses as an absolute URL whose protocol is http:,
// https: or mailto:. Anything else (javascript:, file:, data:, custom schemes,
// relative paths, non-strings, malformed or overly long input) is rejected
// with an error result and shell.openExternal is never called.
// Electron-free so it can be unit tested: main passes shell.openExternal.

/** The only protocols that may leave the app. */
export const ALLOWED_EXTERNAL_PROTOCOLS = Object.freeze(['http:', 'https:', 'mailto:']);

/** Longer input is rejected outright (no real documentation link needs more). */
export const MAX_EXTERNAL_URL_LENGTH = 2048;

// Control characters and whitespace inside the URL. The WHATWG parser silently
// strips tabs and newlines, so reject them up front rather than open something
// other than what the link showed.
function hasUnsafeChars(text) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // C0 controls and space, DEL and C1 controls, LINE / PARAGRAPH SEPARATOR.
    if (code <= 0x20 || (code >= 0x7f && code <= 0x9f) || code === 0x2028 || code === 0x2029) return true;
  }
  return false;
}

function fail(code, message) {
  return { ok: false, code, message };
}

/**
 * Validates `input` against the allow-list.
 * @param {unknown} input
 * @returns {{ ok: true, url: string } | { ok: false, code: string, message: string }}
 */
export function validateExternalUrl(input) {
  if (typeof input !== 'string') return fail('bad_request', 'openExternal needs a URL string.');
  if (input.length > MAX_EXTERNAL_URL_LENGTH) return fail('too_long', `The link is longer than ${MAX_EXTERNAL_URL_LENGTH} characters.`);
  const text = input.trim();
  if (!text) return fail('invalid_url', 'The link is empty.');
  if (hasUnsafeChars(text)) return fail('invalid_url', 'The link contains spaces or control characters.');

  let url;
  try {
    // No base URL: relative paths, anchors and protocol-relative links throw.
    url = new URL(text);
  } catch {
    return fail('invalid_url', 'The link is not an absolute URL.');
  }

  if (!ALLOWED_EXTERNAL_PROTOCOLS.includes(url.protocol)) {
    return fail('scheme_not_allowed', 'Only http, https and mailto links can be opened.');
  }
  if (url.protocol === 'mailto:') {
    if (!url.pathname) return fail('invalid_url', 'The mailto link has no address.');
  } else {
    if (!url.hostname) return fail('invalid_url', 'The link has no host.');
    if (url.username || url.password) return fail('credentials_not_allowed', 'Links with a user name or password are not opened.');
  }

  const href = url.href;
  if (href.length > MAX_EXTERNAL_URL_LENGTH) return fail('too_long', `The link is longer than ${MAX_EXTERNAL_URL_LENGTH} characters.`);
  return { ok: true, url: href };
}

/**
 * @param {{ openExternal: (url: string) => Promise<void> }} deps  Electron's shell.openExternal
 */
export function createOpenExternalHandler({ openExternal }) {
  return {
    /**
     * @param {unknown} input
     * @returns {Promise<{ ok: true, url: string } | { ok: false, code: string, message: string }>}
     */
    async openExternal(input) {
      const checked = validateExternalUrl(input);
      if (!checked.ok) return checked;
      try {
        await openExternal(checked.url);
      } catch (err) {
        return fail('open_failed', err?.message || String(err));
      }
      return { ok: true, url: checked.url };
    },
  };
}
