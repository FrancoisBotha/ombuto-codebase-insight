// logic/self-assign-or-compare, positive: every line marked "finding" is one.
export function resize(box, width, height) {
  width = width; // finding: the parameter is assigned to itself
  if (box.height < box.height) return null; // finding: never true
  return { width, height };
}

export class Point {
  constructor(x, y) {
    this.x = this.x; // finding: meant this.x = x
    this.y = y;
  }

  equals(other) {
    return this.x === this.x && this.y === other.y; // finding: meant other.x
  }
}

export function pick(items, i, j) {
  items[i] = items[i]; // finding: meant items[j]
  return (j) == j; // finding: parentheses normalise away
}
