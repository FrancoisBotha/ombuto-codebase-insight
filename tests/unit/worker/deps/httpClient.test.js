// DEPHL-004 (epic 8 NFR-014): the shared HTTP helper every online lookup
// client uses. It rate limits requests, times them out and sends a generic
// User-Agent that carries no user, repo or machine identifiers. All network
// calls are stubbed.
import { describe, it, expect, vi } from 'vitest';
import os from 'node:os';
import {
  createHttpClient,
  LookupHttpError,
  LOOKUP_USER_AGENT,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MIN_INTERVAL_MS,
} from '../../../../src/worker/deps/lookups/httpClient.js';

const okJson = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('lookup HTTP helper', () => {
  it('has sane defaults for the timeout and the rate limit', () => {
    expect(DEFAULT_TIMEOUT_MS).toBeGreaterThan(0);
    expect(DEFAULT_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
    expect(DEFAULT_MIN_INTERVAL_MS).toBeGreaterThan(0);
  });

  it('sends a generic User-Agent with no user, machine or repo identifiers', async () => {
    const fetch = vi.fn(async () => okJson({ ok: true }));
    const http = createHttpClient({ fetch, minIntervalMs: 0 });
    await http.postJson('https://api.osv.dev/v1/querybatch', { queries: [] });
    const [, init] = fetch.mock.calls[0];
    const ua = new Headers(init.headers).get('user-agent');
    expect(ua).toBe(LOOKUP_USER_AGENT);
    expect(ua).toMatch(/^[\w.\-/ ()]+$/);
    for (const ident of [os.userInfo().username, os.hostname(), process.cwd()]) {
      if (ident && ident.length > 2) expect(ua.toLowerCase()).not.toContain(ident.toLowerCase());
    }
    // Only the headers the helper needs; nothing that identifies the caller.
    const names = [...new Headers(init.headers).keys()].sort();
    expect(names).toEqual(['accept', 'content-type', 'user-agent']);
  });

  it('postJson sends the body as JSON and returns the parsed response', async () => {
    const fetch = vi.fn(async () => okJson({ results: [1] }));
    const http = createHttpClient({ fetch, minIntervalMs: 0 });
    const out = await http.postJson('https://example.test/x', { a: 1 });
    expect(out).toEqual({ results: [1] });
    expect(fetch.mock.calls[0][1].method).toBe('POST');
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ a: 1 });
  });

  it('applies a rate limit: requests are spaced at least minIntervalMs apart', async () => {
    let clock = 1_000;
    const sleeps = [];
    const sleep = vi.fn(async (ms) => {
      sleeps.push(ms);
      clock += ms;
    });
    const at = [];
    const fetch = vi.fn(async () => {
      at.push(clock);
      return okJson({});
    });
    const http = createHttpClient({ fetch, minIntervalMs: 200, now: () => clock, sleep });
    await Promise.all([http.getJson('https://example.test/1'), http.getJson('https://example.test/2'), http.getJson('https://example.test/3')]);
    expect(at).toHaveLength(3);
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(200);
    expect(at[2] - at[1]).toBeGreaterThanOrEqual(200);
    expect(sleeps.length).toBeGreaterThanOrEqual(2);
  });

  it('times out a request that does not answer and reports kind "timeout"', async () => {
    const fetch = vi.fn(
      (url, init) =>
        new Promise((_, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')));
        }),
    );
    const http = createHttpClient({ fetch, minIntervalMs: 0, timeoutMs: 20 });
    const err = await http.getJson('https://example.test/slow').catch((e) => e);
    expect(err).toBeInstanceOf(LookupHttpError);
    expect(err.kind).toBe('timeout');
    expect(err.message).toMatch(/timed out/i);
  });

  it('turns a network error into kind "network"', async () => {
    const fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const http = createHttpClient({ fetch, minIntervalMs: 0 });
    const err = await http.getJson('https://example.test/x').catch((e) => e);
    expect(err).toBeInstanceOf(LookupHttpError);
    expect(err.kind).toBe('network');
  });

  it('turns a non-2xx response into kind "http" with the status', async () => {
    const fetch = vi.fn(async () => new Response('nope', { status: 503 }));
    const http = createHttpClient({ fetch, minIntervalMs: 0 });
    const err = await http.getJson('https://example.test/x').catch((e) => e);
    expect(err).toBeInstanceOf(LookupHttpError);
    expect(err.kind).toBe('http');
    expect(err.status).toBe(503);
    expect(err.message).toContain('503');
  });

  it('turns an unparseable body into kind "parse"', async () => {
    const fetch = vi.fn(async () => new Response('<html>', { status: 200 }));
    const http = createHttpClient({ fetch, minIntervalMs: 0 });
    const err = await http.getJson('https://example.test/x').catch((e) => e);
    expect(err).toBeInstanceOf(LookupHttpError);
    expect(err.kind).toBe('parse');
  });
});
