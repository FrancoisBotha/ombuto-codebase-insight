// Stub Ollama HTTP server for the Ollama provider tests (ASK-004). Listens on
// 127.0.0.1 (a loopback endpoint), answers /api/tags with the configured
// models and streams /api/chat as NDJSON, one chunk per token. It records each
// request (method, path, parsed JSON body) and whether the client went away
// before the stream finished.
import http from 'node:http';

/**
 * @param {object} [options]
 * @param {string[]} [options.models]        model names returned by /api/tags
 * @param {string[]} [options.tokens]        tokens streamed by /api/chat
 * @param {number} [options.tokenDelayMs]    delay between streamed chunks
 * @param {{status: number, error: string}} [options.chatError]  answer /api/chat with this error
 * @param {number} [options.tagsStatus]      HTTP status for /api/tags (default 200)
 */
export async function startOllamaStub(options = {}) {
  const settings = { models: ['qwen2.5-coder:3b'], tokens: ['Hel', 'lo', ' world'], tokenDelayMs: 0, tagsStatus: 200, ...options };
  const requests = [];
  const state = { clientAborted: false, chunksSent: 0 };

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      let body = null;
      try {
        body = raw ? JSON.parse(raw) : null;
      } catch {
        body = raw;
      }
      requests.push({ method: req.method, path: req.url, body });

      if (req.method === 'GET' && req.url === '/api/tags') {
        if (settings.tagsStatus !== 200) {
          res.writeHead(settings.tagsStatus, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'tags failed' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            models: settings.models.map((name) => ({ name, model: name, size: 1000, details: { family: 'qwen2' } })),
          }),
        );
        return;
      }

      if (req.method === 'POST' && req.url === '/api/chat') {
        if (settings.chatError) {
          res.writeHead(settings.chatError.status, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: settings.chatError.error }));
          return;
        }
        const model = body?.model;
        res.on('close', () => {
          if (!res.writableFinished) state.clientAborted = true;
        });
        if (body?.stream === false) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              model,
              message: { role: 'assistant', content: settings.tokens.join('') },
              done: true,
              eval_count: settings.tokens.length,
              prompt_eval_count: 7,
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/x-ndjson' });
        for (const token of settings.tokens) {
          if (res.destroyed) return;
          res.write(JSON.stringify({ model, message: { role: 'assistant', content: token }, done: false }) + '\n');
          state.chunksSent += 1;
          if (settings.tokenDelayMs > 0) await new Promise((r) => setTimeout(r, settings.tokenDelayMs));
        }
        if (res.destroyed) return;
        res.end(
          JSON.stringify({
            model,
            message: { role: 'assistant', content: '' },
            done: true,
            done_reason: 'stop',
            eval_count: settings.tokens.length,
            prompt_eval_count: 7,
          }) + '\n',
        );
        return;
      }

      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('404 page not found');
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    endpoint: `http://127.0.0.1:${port}`,
    port,
    requests,
    state,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

/** A loopback endpoint nothing is listening on. */
export async function unusedEndpoint() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return `http://127.0.0.1:${port}`;
}
