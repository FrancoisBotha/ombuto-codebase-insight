// Fixture for js-child-process-exec. Never executed.
const { exec } = require('child_process');
const cp = require('node:child_process');

function log(req, res) {
  exec('git log ' + req.query.ref, () => res.end()); // expect-match
}

function build(dir) {
  cp.execSync(`make -C ${dir}`); // expect-match
}

module.exports = { log, build };
