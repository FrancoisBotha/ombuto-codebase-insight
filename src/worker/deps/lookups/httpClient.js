// Shared HTTP helper for the worker's online dependency lookups (DEPHL-004,
// epic 8 NFR-013 / NFR-014). The OSV.dev client and the registry clients all
// go through it, so every outbound request gets the same three guarantees:
//
// - Rate limit: requests are serialised and started at least `minIntervalMs`
//   apart (default 100 ms, so at most 10 requests a second per client).
// - Timeout: each request is aborted after `timeoutMs` (default 15 s).
// - Generic User-Agent: LOOKUP_USER_AGENT names the product only. No user
//   name, host name, repo path or any other identifier is sent, and the only
//   headers are User-Agent, Accept and (for POST) Content-Type.
//
// `getText` (DEPHL-005) returns the body unparsed plus the response headers
// as a plain lower-cased object, for registries that answer in XML or plain
// text (Maven Central, the Go module proxy). It sends `Accept: */*`.
//
// Failures are thrown as LookupHttpError with a `kind` of network | timeout |
// http | parse so callers can turn them into "not checked" plus a reason.
// `fetch`, `now` and `sleep` are injectable; tests never touch the network.

/** Generic client identifier. Must never carry user, repo or machine details. */
export const LOOKUP_USER_AGENT = 'ombuto-codebase-insight (dependency lookups)';
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_MIN_INTERVAL_MS = 100;

export class LookupHttpError extends Error {
  /**
   * @param {'network'|'timeout'|'http'|'parse'} kind
   * @param {string} message
   * @param {{status?: number|null, cause?: unknown}} [extra]
   */
  constructor(kind, message, { status = null, cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'LookupHttpError';
    this.kind = kind;
    this.status = status;
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function describeCause(err) {
  const inner = err?.cause?.code ?? err?.cause?.message;
  const msg = err instanceof Error ? err.message : String(err);
  return inner && !msg.includes(inner) ? `${msg}: ${inner}` : msg;
}

/**
 * @param {object} [options]
 * @param {typeof fetch} [options.fetch=globalThis.fetch]
 * @param {number} [options.timeoutMs=DEFAULT_TIMEOUT_MS]
 * @param {number} [options.minIntervalMs=DEFAULT_MIN_INTERVAL_MS]
 * @param {() => number} [options.now=Date.now]   milliseconds
 * @param {(ms: number) => Promise<void>} [options.sleep]
 * @returns {{getJson: (url: string) => Promise<any>, postJson: (url: string, body: unknown) => Promise<any>,
 *            getText: (url: string) => Promise<{text: string, headers: Record<string, string>}>, timeoutMs: number}}
 */
export function createHttpClient({
  fetch = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  minIntervalMs = DEFAULT_MIN_INTERVAL_MS,
  now = Date.now,
  sleep = defaultSleep,
} = {}) {
  if (typeof fetch !== 'function') throw new TypeError('createHttpClient: fetch is not available');

  // Rate limit: each request waits for the previous one's slot, then claims
  // the next slot `minIntervalMs` later.
  let gate = Promise.resolve();
  let nextSlot = 0;
  function takeSlot() {
    const turn = gate.then(async () => {
      const wait = nextSlot - now();
      if (wait > 0) await sleep(wait);
      nextSlot = now() + minIntervalMs;
    });
    gate = turn.catch(() => {});
    return turn;
  }

  async function request(url, { method = 'GET', body, raw = false } = {}) {
    await takeSlot();
    const headers = { 'User-Agent': LOOKUP_USER_AGENT, Accept: raw ? '*/*' : 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const timeoutError = () => new LookupHttpError('timeout', `request timed out after ${Math.round(timeoutMs / 100) / 10} s`);

    let response;
    let text;
    try {
      response = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        redirect: 'follow',
      });
      text = await response.text();
    } catch (err) {
      if (timedOut) throw timeoutError();
      throw new LookupHttpError('network', `network error (${describeCause(err)})`, { cause: err });
    } finally {
      clearTimeout(timer);
    }
    if (timedOut) throw timeoutError();

    if (!response.ok) {
      throw new LookupHttpError('http', `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`, {
        status: response.status,
      });
    }
    if (raw) {
      const out = {};
      response.headers?.forEach?.((value, name) => {
        out[name.toLowerCase()] = value;
      });
      return { text, headers: out };
    }
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new LookupHttpError('parse', 'response was not valid JSON', { status: response.status, cause: err });
    }
  }

  return {
    timeoutMs,
    getJson: (url) => request(url),
    postJson: (url, body) => request(url, { method: 'POST', body }),
    getText: (url) => request(url, { raw: true }),
  };
}
