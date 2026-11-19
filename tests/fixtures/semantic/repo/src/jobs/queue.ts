// Background job queue.

export interface Job {
  id: string;
  kind: string;
  attempts: number;
  lastError?: string;
  leasedUntil?: number;
}

export function moveToDeadLetter(job: Job, error: Error, store: Map<string, Job[]>): void {
  job.lastError = error.message;
  const list = store.get('dead') ?? [];
  list.push(job);
  store.set('dead', list);
}

export function backoffWithJitter(attempt: number, baseMs: number, capMs: number): number {
  const exp = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.floor(Math.random() * exp);
}

export function leaseNextJob(ready: Job[], now: number, leaseMs: number): Job | undefined {
  const job = ready.find((j) => !j.leasedUntil || j.leasedUntil < now);
  if (job) job.leasedUntil = now + leaseMs;
  return job;
}
