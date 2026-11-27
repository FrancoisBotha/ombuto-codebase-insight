// logic/self-assign-or-compare, negative: no finding.
export function isMissing(x) {
  return x !== x || x != x; // the NaN idiom
}

export function scale(width, height) {
  width = height;
  width += width;
  return width * width === height;
}

export class Box {
  get size() {
    return this._size;
  }

  set size(value) {
    this._size = this._size; // inside a setter
    this.notify(value);
  }

  refresh() {
    this.size = this.size; // re-runs the setter on purpose
  }
}
