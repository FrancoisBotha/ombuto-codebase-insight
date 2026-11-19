// Test helpers for the remote provider clients (GUARD-003): a stubbed fetch
// that records each request and answers with a canned response, an SSE body
// builder, and an in-memory API key store.

export const SECRET_KEY = 'sk-test-SUPERSECRET-0123456789abcdef';

/** An in-memory stand-in for the GUARD-002 key store; counts getKey calls. */
export function memoryKeyStore(keys = {}) {
  const store = { ...keys };
  const calls = [];
  return {
    calls,
    set(provider, key) {
      store[provider] = key;
    },
    getKey(provider) {
      calls.push(provider);
      return store[provider] ?? null;
    },
    hasKey: (provider) => provider in store,
  };
}

/** Formats SSE events: each item is a data object/string, or { event, data }. */
export function sse(events) {
  return events
    .map((e) => {
      if (typeof e === 'string') return e.startsWith(':') ? `${e}\n\n` : `data: ${e}\n\n`;
      if (e && typeof e === 'object' && 'event' in e) {
        return `event: ${e.event}\ndata: ${typeof e.data === 'string' ? e.data : JSON.stringify(e.data)}\n\n`;
      }
      return `data: ${JSON.stringify(e)}\n\n`;
    })
    .join('');
}

/** Splits text into chunks of `size` characters, to exercise buffering across reads. */
export function chunked(text, size = 7) {
  const out = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

function streamOf(chunks, signal, { hang = false } = {}) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      const onAbort = () => {
        try {
          controller.error(new DOMException('The operation was aborted.', 'AbortError'));
        } catch {
          // already closed
        }
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      if (!hang) controller.close();
    },
  });
}

/**
 * A fetch stub. `respond(request)` returns
 *   { status?, headers?, chunks?: string[], body?: string, hang?: boolean, throws?: Error }
 * where `chunks` are streamed and `hang` keeps the stream open until abort.
 */
export function stubFetch(respond) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    const request = {
      url: String(url),
      method: init.method ?? 'GET',
      headers: Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
      signal: init.signal,
    };
    requests.push(request);
    if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const r = (await respond(request)) ?? {};
    if (r.throws) throw r.throws;
    const chunks = r.chunks ?? (r.body !== undefined ? [r.body] : []);
    return new Response(streamOf(chunks, init.signal, { hang: r.hang }), {
      status: r.status ?? 200,
      headers: r.headers ?? { 'content-type': 'text/event-stream' },
    });
  };
  return { fetch, requests };
}

export const MESSAGES = [
  { role: 'system', content: 'You answer questions about a codebase.' },
  { role: 'user', content: 'What does main.js do?' },
];

export async function collect(stream) {
  const tokens = [];
  for await (const t of stream) tokens.push(t);
  return tokens;
}
