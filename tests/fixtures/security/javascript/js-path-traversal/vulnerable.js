// Fixture for js-path-traversal. Never executed.
const fs = require('fs');
const path = require('path');

function routes(router) {
  router.get('/file', (req, res) => {
    const name = req.query.name;
    fs.readFile(path.join(__dirname, 'files', name), (err, data) => res.send(data)); // expect-match
  });
  router.get('/dl/:file', (req, res) => {
    res.sendFile(req.params.file); // expect-match
  });
}

module.exports = { routes };
