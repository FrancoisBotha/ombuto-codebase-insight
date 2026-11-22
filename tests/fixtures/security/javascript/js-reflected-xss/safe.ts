// Safe counterpart for js-reflected-xss: JSON responses, constant text and
// values that did not come from the request.
export function routes(app, users) {
  app.get('/hello', (req, res) => {
    res.json({ name: req.query.name });
  });
  app.get('/ok', (req, res) => {
    const user = users.find(req.params.id);
    res.send('ok');
    res.write(user.displayName);
    res.end();
  });
}
