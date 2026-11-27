// logic/self-assign-or-compare, positive (TypeScript).
export function clamp(value: number, max: number): number {
  if (value > value) return max; // finding
  max = max; // finding
  return value;
}

export class Range {
  private low = 0;

  setLow(low: number): void {
    this.low = this.low; // finding: meant this.low = low
  }
}
