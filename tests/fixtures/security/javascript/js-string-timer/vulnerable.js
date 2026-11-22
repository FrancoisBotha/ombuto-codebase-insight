// Fixture for js-string-timer. Never executed.
function poll(name) {
  setTimeout('refresh_' + name + '()', 1000); // expect-match
}

function every(req) {
  setInterval(`tick(${req.query.n})`, 500); // expect-match
  setTimeout(req.body.callback, 10); // expect-match
}

module.exports = { poll, every };
