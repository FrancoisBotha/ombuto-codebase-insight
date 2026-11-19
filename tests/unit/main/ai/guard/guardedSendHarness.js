// Test harness for the guarded send path (GUARD-004): real provider and guard
// settings stores over memory, an in-memory key store, a stubbed fetch that
// answers in the OpenRouter / Anthropic / OpenAI / Ollama stream formats, and
// helpers to read guard_log back.
import { createProviderSettingsStore } from '../../../../../src/main/settings/providerSettingsStore.js';
import { createGuardSettingsStore } from '../../../../../src/main/settings/guardSettingsStore.js';
import { memoryKeyStore, stubFetch, sse, SECRET_KEY } from '../providers/remote/stubFetch.js';

export { SECRET_KEY };

export function memoryStore(initial = {}) {
  const data = { ...initial };
  return { data, get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = v) };
}

/** The streamed body each provider's API would send for `text`. */
export function replyFor(url, text) {
  const words = text.split(/(?<= )/);
  if (url.includes('anthropic.com')) {
    return {
      chunks: [
        sse([
          { event: 'message_start', data: { type: 'message_start', message: { usage: { input_tokens: 10 } } } },
          ...words.map((w) => ({ event: 'content_block_delta', data: { type: 'content_block_delta', delta: { type: 'text_delta', text: w } } })),
          { event: 'message_stop', data: { type: 'message_stop' } },
        ]),
      ],
    };
  }
  if (url.includes('/api/chat')) {
    return {
      headers: { 'content-type': 'application/x-ndjson' },
      chunks: [...words.map((w) => JSON.stringify({ message: { content: w }, done: false }) + '\n'), JSON.stringify({ done: true }) + '\n'],
    };
  }
  return { chunks: [sse([...words.map((w) => ({ choices: [{ delta: { content: w } }] })), '[DONE]'])] };
}

/**
 * @param {object} [opts]
 * @param {'openrouter'|'anthropic'|'openai'|'ollama'} [opts.provider]
 * @param {string} [opts.reply]  the stubbed model's answer
 * @param {object} [opts.guard]  initial guard settings store contents
 * @param {(request: object) => object} [opts.respond]  overrides the stubbed response
 */
export function remoteSetup({ provider = 'openrouter', reply = 'OK.', guard = {}, respond } = {}) {
  const settingsStore = memoryStore();
  const providerSettings = createProviderSettingsStore({ store: settingsStore });
  if (provider === 'openrouter') {
    providerSettings.setActiveProvider('openrouter');
    providerSettings.setOpenRouterModel('vendor/model-test');
  } else if (provider === 'ollama') {
    providerSettings.setActiveProvider('ollama');
    providerSettings.setOllamaEndpoint('http://10.1.2.3:11434');
    providerSettings.setOllamaModel('qwen-remote');
  } else {
    providerSettings.setActiveProvider('direct');
    providerSettings.setDirectProvider(provider);
    providerSettings.setDirectModel(`${provider}-model-test`);
  }
  const guardStore = memoryStore(guard);
  const guardSettings = createGuardSettingsStore({ store: guardStore });
  const keyStore = memoryKeyStore({ openrouter: SECRET_KEY, anthropic: SECRET_KEY, openai: SECRET_KEY });
  const { fetch, requests } = stubFetch((req) => (respond ? respond(req) : replyFor(req.url, reply)));
  return { providerSettings, guardSettings, keyStore, fetch, requests, settingsStore, guardStore };
}

export function guardLogRows(db) {
  return db.prepare('SELECT * FROM guard_log ORDER BY id').all();
}

/** Every string inside a value (deep), for leak checks. */
export function strings(value, out = [], seen = new Set()) {
  if (typeof value === 'string') out.push(value);
  else if (value && typeof value === 'object') {
    if (seen.has(value)) return out;
    seen.add(value);
    if (value instanceof Error) {
      out.push(String(value.message), String(value.stack ?? ''));
      if (value.cause) strings(value.cause, out, seen);
    }
    for (const v of Array.isArray(value) ? value : Object.values(value)) strings(v, out, seen);
  }
  return out;
}

export async function drain(stream) {
  const tokens = [];
  for await (const t of stream) tokens.push(t);
  return { tokens, result: await stream.result };
}
