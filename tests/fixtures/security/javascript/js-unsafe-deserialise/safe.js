// Safe counterpart for js-unsafe-deserialise: data-only JSON.
const serialize = require('node-serialize');

const text = serialize.serialize({ a: 1 });
function profile(req, res) {
  res.json(JSON.parse(req.cookies.profile));
}
module.exports = { text, profile };
