// logic/duplicate-condition: ambiguous. The conditions look the same, but a
// call or another side effect in the chain may change the answer, so the rule
// stays silent.

export function calls(queue) {
  if (queue.isEmpty()) return 1;
  else if (queue.isEmpty()) return 2; // isEmpty() may change what it reads
  return 0;
}

export async function awaited(load) {
  if (await load()) return 1;
  else if (await load()) return 2;
  return 0;
}

export function updates(it) {
  if (it.next++ > 3) return 1;
  else if (it.next++ > 3) return 2;
  return 0;
}

export function callElsewhereInChain(state, refresh) {
  if (state.ready) return 1;
  else if (refresh(state)) return 2; // may change state.ready
  else if (state.ready) return 3;
  return 0;
}
