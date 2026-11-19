// vitest.config.js test lanes (MODST-009). Wall-clock budget tests
// (*.perf.test.js) run in their own `perf` project, after the `unit` project
// and one file at a time, so parallel test files cannot push them over budget.
import { describe, it, expect } from 'vitest';
import config from '../../vitest.config.js';

const projects = config.test?.projects ?? [];
const project = (name) => projects.find((p) => p.test?.name === name);

describe('vitest.config.js lanes', () => {
  it('has a unit project and a perf project', () => {
    expect(project('unit')).toBeTruthy();
    expect(project('perf')).toBeTruthy();
  });

  it('keeps *.perf.test.js out of the unit lane and puts only them in the perf lane', () => {
    expect(project('unit').test.include).toContain('tests/**/*.test.js');
    expect(project('unit').test.exclude).toContain('tests/**/*.perf.test.js');
    expect(project('perf').test.include).toEqual(['tests/**/*.perf.test.js']);
  });

  it('runs the perf lane after the unit lane, one file at a time', () => {
    const unitOrder = project('unit').test.sequence?.groupOrder ?? 0;
    expect(project('perf').test.sequence.groupOrder).toBeGreaterThan(unitOrder);
    expect(project('perf').test.fileParallelism).toBe(false);
  });

  it('both lanes inherit the root config (Vue plugin, aliases)', () => {
    expect(project('unit').extends).toBe(true);
    expect(project('perf').extends).toBe(true);
  });
});
