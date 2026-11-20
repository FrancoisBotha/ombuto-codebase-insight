const { helper } = require('./helper');

setup();

class Service {
  constructor(repo) {
    this.repo = repo;
  }

  async load(id) {
    const item = await this.repo.find(id);
    this.validate(item);
    helper(item);
    return new Item(item);
  }

  validate(item) {
    console.log(item);
  }
}

function factorial(n) {
  return n <= 1 ? 1 : n * factorial(n - 1);
}

function outer() {
  function inner() {
    return compute();
  }
  return inner();
}

module.exports = { Service, factorial, outer };
