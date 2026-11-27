// Fixture (XLAP-012): look-alikes that must stay silent.
async function load() {}

export function run() {
  function load() {
    return 1;
  }
  load(); // the local sync function shadows the module's async one
}

export class Queue {
  async tick() {}

  static create() {}

  start() {
    setInterval(function () {
      this.tick(); // `this` is rebound by the function expression
    }, 10);
  }

  restart() {
    this.create(); // the static create is not an instance method
  }
}

export const api = {
  async fetchAll() {},
  refresh() {
    this.fetchAll(); // an object literal: `this` depends on the caller
  },
};

async function* stream() {}

export function drain() {
  stream(); // an async generator returns an iterator, not a promise
}

// Harness run on this repository (XLAP-012): framework callbacks whose
// return value the caller ignores, so awaiting inside would change nothing.
async function refresh() {}

export function setup(onMounted, watch, useEffect, onRunEvent, source) {
  onMounted(() => {
    refresh(); // a lifecycle hook
  });
  watch(source, () => {
    refresh(); // a watcher callback
  });
  useEffect(() => {
    refresh(); // an effect: the callback can't itself be async
  }, []);
  setTimeout(() => {
    refresh(); // a timer callback
  }, 100);
  function onEvent() {
    refresh(); // a subscription registered by name below
  }
  return onRunEvent(onEvent);
}
