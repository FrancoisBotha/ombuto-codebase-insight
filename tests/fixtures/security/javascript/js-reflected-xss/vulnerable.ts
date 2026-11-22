// Fixture for js-reflected-xss. Never executed.
export function routes(app) {
  app.get('/hello', (req, res) => {
    res.send(`<h1>Hello ${req.query.name}</h1>`); // expect-match
  });
  app.post('/echo', (req, res) => {
    const msg = req.body.message;
    res.write('<p>' + msg + '</p>'); // expect-match
    res.end(req.params.tail); // expect-match
  });
}
