// error-handling/swallowed-exception: ambiguous, so no finding.
// The callee can't be resolved (a global, `this`, a parameter), so the rule
// can't tell whether the protected code has a side effect. Uncertainty means silence.
export async function save(record) {
  try {
    await db.insert(record);
  } catch (err) {
  }
}

export class Repo {
  persist(row) {
    try {
      this.store.put(row);
    } catch (e) {}
  }
}

export function viaParameter(client, msg) {
  try {
    client.send(msg);
  } catch (e) {}
}

export function destructured(api) {
  try {
    api.post();
  } catch ({ message }) {}
}
