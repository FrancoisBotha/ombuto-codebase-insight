// AIEXP-002: the worker-to-main AI request path in the worker manager. An
// AI_REQUEST from the worker goes to main's injected onAiRequest with the
// active run; the answer goes back to the same worker as AI_RESPONSE. The
// request is not relayed to the renderer, and a failure is answered ok:false.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createWorkerManager } from '../../../src/main/pipeline/workerManager.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
  }
  postMessage(msg) {
    this.sent.push(msg);
  }
  kill() {
    this.emit('exit', 0);
  }
  reply(msg) {
    this.emit('message', msg);
  }
}

const SHA = 'a'.repeat(40);
let manager;
afterEach(() => manager?.dispose());

function setup(onAiRequest) {
  const children = [];
  const events = [];
  manager = createWorkerManager({
    fork: () => {
      const c = new FakeChild();
      children.push(c);
      return c;
    },
    userDataPath: 'C:\\userdata',
    onEvent: (e) => events.push(e),
    ...(onAiRequest ? { onAiRequest } : {}),
    log: () => {},
  });
  manager.startRun({ repoPath: 'C:\\repo', repoId: 'r1', headSha: SHA });
  return { child: children[0], events };
}

const request = { type: WORKER_MSG.AI_REQUEST, requestId: 'w1', kind: 'module_summary', runId: 3, repoId: 'r1', commitSha: SHA, modulePath: 'src' };
const responses = (child) => child.sent.filter((m) => m.type === WORKER_MSG.AI_RESPONSE);

describe('workerManager AI requests', () => {
  it('passes the request and the active run to onAiRequest and answers the worker', async () => {
    const onAiRequest = vi.fn(async () => ({ ok: true, reused: false, provider: 'ollama', model: 'm', guardLogId: null }));
    const { child, events } = setup(onAiRequest);
    child.reply(request);
    await vi.waitFor(() => expect(responses(child)).toHaveLength(1));
    expect(onAiRequest).toHaveBeenCalledWith(request, { repoPath: 'C:\\repo', repoId: 'r1', headSha: SHA });
    expect(responses(child)[0]).toEqual({ type: WORKER_MSG.AI_RESPONSE, requestId: 'w1', ok: true, reused: false, provider: 'ollama', model: 'm', guardLogId: null });
    expect(events.map((e) => e.type)).not.toContain(WORKER_MSG.AI_REQUEST);
  });

  it('answers ok:false when onAiRequest throws', async () => {
    const { child } = setup(async () => {
      throw new Error('kaput');
    });
    child.reply(request);
    await vi.waitFor(() => expect(responses(child)).toHaveLength(1));
    expect(responses(child)[0]).toMatchObject({ requestId: 'w1', ok: false, error: 'kaput' });
  });

  it('answers ok:false without an AI service or without a run in flight', async () => {
    const { child } = setup(null);
    child.reply(request);
    await vi.waitFor(() => expect(responses(child)).toHaveLength(1));
    expect(responses(child)[0]).toMatchObject({ ok: false });

    child.reply({ type: WORKER_MSG.RUN_COMPLETED, runId: 3, repoId: 'r1', commitSha: SHA, stages: [] });
    child.reply({ ...request, requestId: 'w2' });
    await vi.waitFor(() => expect(responses(child)).toHaveLength(2));
    expect(responses(child)[1]).toMatchObject({ requestId: 'w2', ok: false });
  });
});
