// Labelling round 1 (XLAP-018), callee-never-rejects: the counterpart. Each
// dropped call starts a helper that awaits something that can reject, so the
// finding stays (LibreChat processRun, a TRUE_DEFECT, awaits repo imports too).
import { loadRun, listRuns, getScore } from './wrappers.js';
import { fetchRemote } from 'some-sdk';

export function createRunner(state) {
  async function processRun() {
    const run = await loadRun(state.id);
    state.run = run;
  }

  async function sync() {
    await getScore();
    await fetchRemote();
  }

  async function list() {
    state.runs = await listRuns();
  }

  async function missing() {
    await getScore();
    await state.client.flush();
  }

  function start() {
    processRun();
    sync();
    list();
    missing();
  }

  return { start };
}
