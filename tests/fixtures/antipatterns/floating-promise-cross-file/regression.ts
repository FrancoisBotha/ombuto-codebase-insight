// Labelling round 1 (XLAP-018), callee-never-rejects: a class method that
// awaits only an export that never rejects, imported without an extension.
// No finding after Transform.
import { getScore } from './wrappers';

export class Panel {
  score: number | null = null;

  async refresh(): Promise<void> {
    this.score = await getScore('x');
  }

  open(): void {
    this.refresh();
  }
}
