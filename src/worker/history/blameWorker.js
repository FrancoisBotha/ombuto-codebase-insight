// Worker thread for src/worker/history/blamePool.js. Runs `git blame
// --porcelain` for each path through the safe git runner, at most
// `concurrency` processes at once, and posts every result on `port`. After
// each message it bumps the shared counter and notifies, waking the stage
// thread that blocks in Atomics.wait. Every failure is posted, never thrown,
// so the waiting thread always hears back.
import { workerData } from 'node:worker_threads';

const { port, signal, paths, repoPath, commitSha, concurrency, timeoutMs } = workerData;

const post = (msg) => {
  port.postMessage(msg);
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
};

try {
  // Imported here, not statically, so a load failure is reported as `fatal`.
  const { runGit } = await import('../../shared/git/gitRunner.js');
  const { blameArgs, mapWithConcurrency } = await import('./blamePool.js');
  const { maxInFlight } = await mapWithConcurrency(paths, concurrency, async (filePath, index) => {
    try {
      const { stdout } = await runGit(blameArgs(commitSha, filePath), { cwd: repoPath, timeoutMs, encoding: 'utf8' });
      post({ type: 'result', index, stdout });
    } catch (err) {
      post({ type: 'result', index, error: (err?.message || String(err)).trim(), code: err?.code ?? null });
    }
  });
  post({ type: 'done', maxInFlight });
} catch (err) {
  post({ type: 'fatal', error: err?.message || String(err) });
}
