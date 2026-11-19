import { Base } from './base.js';

export class Widget extends Base {
  size = 1;
  #hidden;
  static registry = new Map();
  label;

  get area() {
    return this.size * this.size;
  }

  render() {
    return this.#hidden;
  }

  onClick = () => {};
}

class Panel extends mixins.Layout {}
