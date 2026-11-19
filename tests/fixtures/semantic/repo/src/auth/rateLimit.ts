// Per-client request throttling.

export class TokenBucket {
  private tokens: number;
  private last: number;

  constructor(private capacity: number, private refillPerSec: number) {
    this.tokens = capacity;
    this.last = Date.now();
  }

  allow(cost: number = 1): boolean {
    const now = Date.now();
    this.tokens = Math.min(this.capacity, this.tokens + ((now - this.last) / 1000) * this.refillPerSec);
    this.last = now;
    if (this.tokens < cost) return false;
    this.tokens -= cost;
    return true;
  }
}

export function slidingWindowCount(hits: number[], now: number, windowMs: number): number {
  let i = 0;
  while (i < hits.length && hits[i] <= now - windowMs) i++;
  hits.splice(0, i);
  return hits.length;
}
