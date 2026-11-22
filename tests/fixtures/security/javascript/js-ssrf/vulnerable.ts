// Fixture for js-ssrf. Never executed.
import axios from 'axios';
import http from 'http';

export function routes(app) {
  app.get('/proxy', async (req, res) => {
    const r = await fetch(req.query.url); // expect-match
    const a = await axios.get(req.query.target); // expect-match
    http.request({ hostname: req.query.host, path: '/' }); // expect-match
    res.send((await r.text()) + a.data);
  });
}
