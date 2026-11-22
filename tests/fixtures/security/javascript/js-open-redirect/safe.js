// Safe counterpart for js-open-redirect: fixed targets, a local path with a
// request id in it, a fixed host, and a target looked up on the server.
const DESTINATIONS = { home: '/', docs: '/docs' };

function destinationFor(key) {
  return DESTINATIONS[key] ?? '/';
}

function routes(app) {
  app.get('/login/done', (req, res) => {
    res.redirect('/dashboard');
  });
  app.get('/users/:id', (req, res) => {
    res.redirect(301, `/profiles/${req.params.id}`);
  });
  app.get('/docs', (req, res) => {
    res.redirect(`https://docs.example.com/${req.query.page}`);
  });
  app.get('/go', (req, res) => {
    res.redirect(destinationFor(req.query.to));
  });
}

module.exports = { routes };
