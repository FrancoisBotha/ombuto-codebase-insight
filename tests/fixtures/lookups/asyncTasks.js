// Test fixture for tests/unit/worker/deps/syncBridge.test.js: async exports the
// sync bridge runs in a worker thread. No network access.
export async function echo(args) {
  await new Promise((resolve) => setTimeout(resolve, 10));
  return { echoed: args };
}

export async function boom() {
  await new Promise((resolve) => setTimeout(resolve, 5));
  throw new Error('boom from the worker');
}

export function hang() {
  return new Promise(() => {
    setInterval(() => {}, 1_000);
  });
}

/** Stands in for lookupAdvisoriesOnline: fails like an offline lookup. */
export async function offline() {
  throw new Error('fetch failed');
}
