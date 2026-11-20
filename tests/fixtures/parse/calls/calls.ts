import { helper } from './helper';

setup();

export class Service {
  private repo: Repo;

  constructor(repo: Repo) {
    this.repo = repo;
    super_init();
  }

  async load(id: string): Promise<Item> {
    const item = await this.repo.find(id);
    this.validate(item);
    helper(item);
    return new Item(item);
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
