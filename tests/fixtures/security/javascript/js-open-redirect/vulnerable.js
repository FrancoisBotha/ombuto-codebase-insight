// Fixture for js-open-redirect. Never executed.
function routes(app) {
  app.get('/login/done', (req, res) => {
    res.redirect(req.query.next); // expect-match
  });
  app.get('/go', (req, res) => {
    const target = req.query.to || '/';
    res.redirect(302, target); // expect-match
  });
  app.get('/back', (req, res) => {
    res.location(req.headers.referer).sendStatus(302); // expect-match
  });
}

module.exports = { routes };
