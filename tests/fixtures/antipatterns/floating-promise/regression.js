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

// Labelling round 1 (XLAP-018), idiom callee-catches-errors: the same-file
// async callee catches around every await and doesn't rethrow, so its
// promise doesn't reject on them and dropping it loses no error (Vue / Pinia
// store savers, JHipster retrieveX helpers).
export function toolStore(api, state) {
  async function saveAgents() {
    state.error = null;
    try {
      await api.invoke('agents:write', state.tools);
    } catch (e) {
      state.error = e.message;
    }
  }

  const retrieveTeam = async (teamId) => {
    try {
      state.team = await api.find(teamId);
    } catch (error) {
      state.alert = error.response;
    }
  };

  function addTool(tool) {
    state.tools = [...state.tools, tool];
    saveAgents();
    return tool;
  }

  function open(teamId) {
    if (teamId) retrieveTeam(teamId);
  }

  return { addTool, open };
}

export class Saver {
  async flush() {
    try {
      await this.api.write(this.buffer);
    } catch (err) {
      this.lastError = err;
    }
  }

  push(item) {
    this.buffer.push(item);
    this.flush();
  }
}

// Labelling round 1 (XLAP-018), idiom promise-chain-handled: the call in
// statement position is the `.catch` / `.then` on a modelled async API,
// so its rejection is handled.
import fsp from 'fs/promises';

export async function cleanup(tempPath) {
  try {
    return await fsp.readFile(tempPath, 'utf8');
  } finally {
    fsp.unlink(tempPath).catch(() => {});
  }
}

export function warm(url) {
  fetch(url).then(() => {}, () => {});
}

// Labelling round 1 (XLAP-018), idiom callee-never-awaits: the same-file
// async callee awaits nothing, so all its work is done before the call
// returns (LibreChat's StreamRunManager.addContentData).
export class RunManager {
  async addContentData(data) {
    this.content[data.index] = data;
    this.send(data);
  }

  onImage(image) {
    this.addContentData({ type: 'image', index: 0, image });
  }
}
