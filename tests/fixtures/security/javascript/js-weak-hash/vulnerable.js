// Fixture for js-weak-hash. Never executed.
const crypto = require('crypto');

function hashPassword(pw) {
  return crypto.createHash('md5').update(pw).digest('hex'); // expect-match
}

function encrypt(key, iv) {
  return crypto.createCipheriv('des-ede3-cbc', key, iv); // expect-match
}

module.exports = { hashPassword, encrypt };
