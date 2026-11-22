// Fixture for js-eval. Never executed.
function calc(req, res) {
  res.send(String(eval(req.body.expr))); // expect-match
}

function compile(body) {
  return new Function(body); // expect-match
}

function template(name) {
  return eval(`render_${name}()`); // expect-match
}

module.exports = { calc, compile, template };
