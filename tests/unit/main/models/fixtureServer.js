// Local HTTP fixture server for the model downloader tests (ASK-002).
// Serves in-memory files, honours Range with 206 unless told to ignore it
// (then it answers 200 with the whole body), can stream slowly so a test can
// cancel mid-transfer, and records each request's path and Range header.
import http from 'node:http';

/**
 * @param {Record<string, Buffer>} files  path ('/a.gguf') → content
 * @param {object} [options]
 * @param {boolean} [options.ignoreRange]  answer 200 with the full body even when Range is sent
 * @param {number} [options.chunkSize]     bytes per write
 * @param {number} [options.chunkDelayMs]  delay between writes (0 = write at once)
 * @param {Record<string, string>} [options.redirects]  path → location
 */
export async function startFixtureServer(files, options = {}) {
  const requests = [];
  const settings = { ignoreRange: false, chunkSize: 16 * 1024, chunkDelayMs: 0, redirects: {}, ...options };

  const server = http.createServer((req, res) => {
    const range = req.headers.range ?? null;
    requests.push({ path: req.url, range, method: req.method });

    const redirect = settings.redirects[req.url];
    if (redirect) {
      res.writeHead(302, { location: redirect });
      res.end();
      return;
    }

    const body = files[req.url];
    if (!body) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not found');
      return;
    }

    let start = 0;
    let status = 200;
    const headers = { 'content-type': 'application/octet-stream', 'accept-ranges': 'bytes' };
    const match = range && /^bytes=(\d+)-$/.exec(range);
    if (match && !settings.ignoreRange) {
      start = Number(match[1]);
      if (start >= body.length) {
        res.writeHead(416, { 'content-range': `bytes */${body.length}` });
        res.end();
        return;
      }
      status = 206;
      headers['content-range'] = `bytes ${start}-${body.length - 1}/${body.length}`;
    }
    const slice = body.subarray(start);
    headers['content-length'] = String(slice.length);
    res.writeHead(status, headers);

    if (!settings.chunkDelayMs) {
      res.end(slice);
      return;
    }
    let offset = 0;
    const timer = setInterval(() => {
      if (res.destroyed) {
        clearInterval(timer);
        return;
      }
      const next = slice.subarray(offset, offset + settings.chunkSize);
      offset += next.length;
      if (offset >= slice.length) {
        clearInterval(timer);
        res.end(next);
      } else {
        res.write(next);
      }
    }, settings.chunkDelayMs);
    res.on('close', () => clearInterval(timer));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const sockets = new Set();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  return {
    url: (p) => `http://127.0.0.1:${port}${p}`,
    requests,
    settings,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
      }),
  };
}
