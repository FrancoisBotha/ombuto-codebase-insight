import { helper } from './helper';

setup();

export class Panel {
  private store: Store;

  constructor(store: Store) {
    this.store = store;
  }

  async load(id: string): Promise<JSX.Element> {
    const item = await this.store.find(id);
    this.validate(item);
    helper(item);
    const model = new Model(item);
    return <div title={model.title}>{format(item)}</div>;
  }

  validate(item: Item): void {
    console.log(item);
  }
}

export function factorial(n: number): number {
  return n <= 1 ? 1 : n * factorial(n - 1);
}

export function outer(): number {
  function inner(): number {
    return compute();
  }
  return inner();
}
