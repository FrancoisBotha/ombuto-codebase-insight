/** Greets someone. */
export function greet(name: string, excited = false): string {
  if (excited) {
    return `Hi ${name}!`;
  }
  return `Hi ${name}`;
}

export class Counter {
  private count = 0;

  /** Adds n. */
  add(n: number): this {
    for (let i = 0; i < n; i++) {
      if (i % 2 === 0 && i > 0 || n < 0) {
        this.count++;
      } else if (i === 3) {
        continue;
      } else {
        this.count--;
      }
    }
    return this;
  }

  reset = (): void => {
    this.count = 0;
  };
}

export interface Shape {
  area(): number;
}

export type Id = string | number;

enum Mode {
  On,
  Off,
}

function helper(xs: number[]): number {
  return xs.reduce((acc, x) => (x > 0 ? acc + x : acc), 0);
}

const unused = 1;
