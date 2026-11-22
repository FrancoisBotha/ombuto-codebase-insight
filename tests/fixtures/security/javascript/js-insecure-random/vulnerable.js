// Fixture for js-insecure-random. Never executed.
function makeToken() {
  return Math.random().toString(36).slice(2); // expect-match
}

const resetCode = Math.floor(Math.random() * 1e6); // expect-match

module.exports = { makeToken, resetCode };
