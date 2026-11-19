// ASK-003 opt-in lane: the real embedded runtime. Skipped unless
// INSIGHT_REAL_LLM=1 and the Qwen2.5-Coder 1.5B model is on disk. It forks
// src/inference/host.js as a Node child process (the host speaks the same
// protocol over process.send as over Electron's parentPort), loads the model
// through the Embedded provider and streams a short answer.
//
// The model is looked up at INSIGHT_LLM_MODEL_PATH, else in the app's
// <userData>/models, else in the ASK-001 spike folder.
//
//   $env:INSIGHT_REAL_LLM = '1'; npx vitest run tests/unit/main/ai/embeddedRuntime.real.test.js
import { describe, it, expect, afterAll } from 'vitest';
import { fork as forkChild } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInferenceClient } from '../../../../src/main/ai/inferenceClient.js';
import { createEmbeddedProvider } from '../../../../src/main/ai/providers/embeddedProvider.js';
import { INFERENCE_HOST_ENTRY } from '../../../../src/shared/inferenceProtocol.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FILE = 'qwen2.5-coder-1.5b-instruct-q4_k_m.gguf';
const MODEL_ID = 'qwen2.5-coder-1.5b-instruct-q4_k_m';

function findModel() {
  const appData = process.env.APPDATA ?? path.join(os.homedir(), '.config');
  const localAppData = process.env.LOCALAPPDATA ?? appData;
  const candidates = [
    process.env.INSIGHT_LLM_MODEL_PATH,
    path.join(appData, 'ombuto-codebase-insight', 'models', FILE),
    path.join(process.env.ASK001_MODELS_DIR ?? path.join(localAppData, 'ombuto-insight-spike', 'models'), FILE),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

const modelPath = process.env.INSIGHT_REAL_LLM === '1' ? findModel() : null;

/** Wraps a Node child process in the UtilityProcess shape the client expects. */
function nodeFork() {
  const child = forkChild(path.join(root, INFERENCE_HOST_ENTRY), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const wrapper = new EventEmitter();
  child.on('message', (m) => wrapper.emit('message', m));
  child.on('exit', (code) => wrapper.emit('exit', code));
  wrapper.postMessage = (m) => child.connected && child.send(m);
  wrapper.kill = () => child.kill();
  wrapper.pid = child.pid;
  return wrapper;
}

describe.skipIf(!modelPath)('embedded runtime, real node-llama-cpp (opt-in: INSIGHT_REAL_LLM=1)', () => {
  const client = createInferenceClient({ fork: nodeFork });
  afterAll(() => client.dispose());

  it('loads the 1.5B model and streams a short answer', async () => {
    const modelStore = {
      registry: { models: [{ id: MODEL_ID, filename: path.basename(modelPath), contextLength: 32768 }] },
      getActiveModelId: () => MODEL_ID,
      getState: () => 'ready',
    };
    const provider = createEmbeddedProvider({ client, modelStore, modelsDir: path.dirname(modelPath) });
    const gen = provider.generate({
      messages: [
        { role: 'system', content: 'Answer in one short sentence.' },
        { role: 'user', content: 'What does a JavaScript function named add usually return?' },
      ],
      maxTokens: 32,
    });
    const tokens = [];
    for await (const t of gen) tokens.push(t);
    const result = await gen.result;
    expect(tokens.length).toBeGreaterThan(0);
    expect(result.text.trim().length).toBeGreaterThan(0);
    expect(result.cancelled).toBe(false);
    expect(result.provider).toBe('embedded');
  }, 180_000);
});
