// collections/mutate-while-iterating: positive (TypeScript).

export function dropEmpty(values: string[]): void {
  for (const v of values) {
    if (v === '') values.splice(values.indexOf(v), 1); // finding
  }
}

export function prepend(stack: number[]): void {
  stack.forEach((n: number) => {
    stack.unshift(n - 1); // finding
  });
}
