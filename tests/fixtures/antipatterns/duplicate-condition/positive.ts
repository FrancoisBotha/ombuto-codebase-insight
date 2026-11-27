// logic/duplicate-condition: positive (TypeScript).

export function kind(x: number | string): string {
  if (typeof x === 'number') return 'n';
  else if (typeof x === 'number') return 'again';
  return 's';
}
