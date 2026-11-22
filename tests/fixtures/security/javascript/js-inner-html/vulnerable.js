// Fixture for js-inner-html. Never executed.
function show(el, html) {
  el.innerHTML = html; // expect-match
  el.insertAdjacentHTML('beforeend', `<b>${html}</b>`); // expect-match
  document.write(location.hash); // expect-match
}

module.exports = { show };
