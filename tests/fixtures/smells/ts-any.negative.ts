// ts/any negative: "any" in a comment, a string, a name, or unknown.
export function parse(input: unknown): string {
  const anyValue = 'type is any';
  const many = [1, 2].some((x) => x > 1); // any
  return String(input) + anyValue + many;
}
