// Safe counterpart for js-weak-hash.
const crypto = require('crypto');

function digest(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encrypt(key, iv) {
  return crypto.createCipheriv('aes-256-gcm', key, iv);
}

module.exports = { digest, encrypt };
