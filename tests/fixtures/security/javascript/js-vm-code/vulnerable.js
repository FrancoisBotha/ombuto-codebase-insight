// Fixture for js-vm-code. Never executed.
const vm = require('node:vm');

function run(req, res) {
  const out = vm.runInNewContext(req.body.code, {}); // expect-match
  res.send(String(out));
}

function compile(source) {
  return new vm.Script(source); // expect-match
}

function expr(name) {
  return vm.runInThisContext(`render_${name}()`); // expect-match
}

module.exports = { run, compile, expr };
