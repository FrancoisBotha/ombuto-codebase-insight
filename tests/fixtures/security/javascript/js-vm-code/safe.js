// Safe counterpart for js-vm-code: constant code, and another module's Script.
const vm = require('node:vm');
const { Script } = require('./my-script');

const BOOT = 'globalThis.ready = true';

function boot(context) {
  vm.runInNewContext('1 + 1', context);
  vm.runInContext(BOOT, context);
  return new Script(context.name);
}

module.exports = { boot };
