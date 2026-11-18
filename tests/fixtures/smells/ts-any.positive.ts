// ts/any positive: explicit any in type positions.
export function parse(input: any): string {
  return String(input);
}
const list: Array<any> = [];
const rec: Record<string, any> = {};
const cast = list as any;
