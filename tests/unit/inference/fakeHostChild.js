// An in-process stand-in for the inference host utilityProcess (ASK-003). It
// runs the real host code (attachHost) over a pair of in-memory ports with a
// fake node-llama-cpp, and behaves like Electron's UtilityProcess towards the
// client: on('message'|'exit'), postMessage(), kill(). crash() simulates the
// process dying on its own (a native crash or out of memory).
import { EventEmitter } from 'node:events';
import { attachHost } from '../../../src/inference/host.js';
import { createFakeLlama } from './fakeLlama.js';

export class FakeHostChild extends EventEmitter {
  constructor({ llama = createFakeLlama(), system } = {}) {
    super();
    this.llama = llama;
    this.alive = true;
    this.posted = [];
    this.pid = Math.floor(Math.random() * 100000);
    this.port = new EventEmitter();
    this.port.postMessage = (msg) => {
      if (!this.alive) return;
      const copy = structuredClone(msg);
      setImmediate(() => this.alive && this.emit('message', copy));
    };
    this.host = attachHost(this.port, {
      loadLlamaModule: async () => llama.module,
      system: system ?? { freeMemBytes: () => 16 * 2 ** 30, physicalCores: () => 8, pid: () => this.pid },
      statSize: () => 1024 ** 3,
    });
  }

  postMessage(msg) {
    if (!this.alive) return;
    this.posted.push(msg);
    const copy = structuredClone(msg);
    setImmediate(() => this.alive && this.port.emit('message', { data: copy }));
  }

  #die(code) {
    if (!this.alive) return false;
    this.alive = false;
    this.host.detach();
    setImmediate(() => this.emit('exit', code));
    return true;
  }

  kill() {
    this.killed = true;
    return this.#die(null);
  }

  crash(code = 1) {
    return this.#die(code);
  }
}

/** A fork() that hands out FakeHostChild instances and remembers them. */
export function createFakeFork(options = {}) {
  const children = [];
  const fork = () => {
    const opts = typeof options === 'function' ? options(children.length) : options;
    const child = new FakeHostChild(opts);
    children.push(child);
    return child;
  };
  return { fork, children };
}
