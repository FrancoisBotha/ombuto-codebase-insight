// Fixture for js-unsafe-deserialise. Never executed.
const serialize = require('node-serialize');

function profile(req, res) {
  const p = serialize.unserialize(req.cookies.profile); // expect-match
  res.json(p);
}

module.exports = { profile };
