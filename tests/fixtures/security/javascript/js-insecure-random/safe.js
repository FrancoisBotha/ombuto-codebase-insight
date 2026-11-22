// Safe counterpart for js-insecure-random: randomness that guards nothing, and crypto for tokens.
const crypto = require('crypto');

const delay = Math.random() * 1000;
function jitter() {
  return Math.random();
}
const token = crypto.randomBytes(32).toString('hex');

module.exports = { delay, jitter, token };
