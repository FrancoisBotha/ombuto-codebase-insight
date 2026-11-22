// Safe counterpart for js-eval.
const two = eval('1 + 1');
const data = JSON.parse(process.argv[2]);
const f = new Function('return 42');
function check(model, input) {
  return model.eval(input);
}
module.exports = { two, data, f, check };
