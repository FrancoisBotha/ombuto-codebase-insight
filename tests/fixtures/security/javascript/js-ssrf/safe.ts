// Safe counterpart for js-ssrf: fixed or configured hosts, a request value only
// in the path of a fixed host, and a cache lookup by request key.
import axios from 'axios';
import http from 'http';

export function routes(app, config, cache) {
  app.get('/status', async (req, res) => {
    const r = await fetch('https://api.example.com/status');
    const a = await axios.get(config.upstreamUrl);
    const u = await fetch(`https://api.example.com/users/${req.params.id}`);
    http.request({ hostname: '127.0.0.1', path: req.url, headers: req.headers });
    res.send(cache.get(req.query.key) ?? (await r.text()) + a.data + (await u.text()));
  });
}
