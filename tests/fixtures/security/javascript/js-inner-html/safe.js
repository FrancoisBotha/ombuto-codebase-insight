// Safe counterpart for js-inner-html.
function show(el, text) {
  el.textContent = text;
  el.innerHTML = '<b>static</b>';
  el.innerHTML = '';
  el.insertAdjacentHTML('beforeend', '<hr>');
  document.write('<p>loading</p>');
}

module.exports = { show };
