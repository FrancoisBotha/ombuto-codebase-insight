// logic/self-assign-or-compare, ambiguous: no finding (uncertainty means silence).
export function sync(el, next) {
  el.scrollTop = el.scrollTop; // el may have a setter (a DOM element does)
  return next() === next(); // calls: the two sides may differ
}

export class Child extends Base {
  constructor() {
    super();
    this.mode = this.mode; // the setter may be inherited
  }
}

export function Legacy() {
  this.x = this.x; // not in a class: a setter may be defined elsewhere
}

export class Keyed {
  reset(k) {
    this[k] = this[k]; // computed name: may be a setter
  }
}
