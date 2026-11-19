import { Engine } from './engine';

/** A base vehicle. */
export abstract class Vehicle {
  abstract describe(): string;
}

interface Serializable {
  serialize(): string;
}

interface Named extends Serializable {
  name: string;
}

export class Car<T> extends Vehicle implements Named, Comparable<Car<T>> {
  public name: string;
  private engine: Engine;
  protected wheels: Wheel[] = [];
  #secret = 42;
  readonly tags: Map<string, Tag>;
  static count = 0;
  payload?: T;
  untyped = 'x';
  declared;

  constructor(private readonly owner: Owner, public plate: string, label: string) {
    super();
  }

  get speed(): Speed {
    return this.engine.speed;
  }

  set speed(value: Speed) {}

  private start(): Promise<Status> {
    return Promise.resolve(Status.On);
  }

  describe() {
    return 'car';
  }

  serialize(): string {
    return '';
  }

  onTick = (): Tick => new Tick();
}

export function build(spec: Spec): Car<Spec> {
  return new Car(spec.owner, spec.plate, '');
}
