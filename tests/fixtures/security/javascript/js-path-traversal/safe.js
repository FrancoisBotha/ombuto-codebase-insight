// Safe counterpart for js-path-traversal: fixed paths and paths from config.
const fs = require('fs');
const path = require('path');

function routes(router, config) {
  router.get('/', (req, res) => {
    fs.readFile(path.join(__dirname, 'static', 'index.html'), (err, data) => res.send(data));
  });
  const settings = fs.readFileSync(config.settingsPath, 'utf8');
  return settings;
}

module.exports = { routes };
