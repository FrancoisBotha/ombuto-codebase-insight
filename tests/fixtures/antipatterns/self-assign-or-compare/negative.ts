// logic/self-assign-or-compare, negative (TypeScript): no finding.
export function isMissing(n: number): boolean {
  return n !== n; // the NaN idiom
}

export class Counter {
  private count = 0;

  set value(v: number) {
    this.count = v;
  }

  touch(): void {
    this.value = this.value; // the class defines a setter for value
  }

  get value(): number {
    return this.count;
  }
}
