// The Indexing Rails note text (RAILS-009, epic 31 §6): one line per detected
// app, "Rails app detected at <root> · N routes (M skipped as dynamic) · K
// constants unresolved", and nothing for a non-Rails repo.
import { describe, it, expect } from 'vitest';
import { railsNoteLines, REPO_ROOT_LABEL } from '../../../src/renderer/lib/railsNoteModel.js';

const app = (root, routeCount, skippedRouteCount, unresolvedConstantCount) => ({ root, routeCount, skippedRouteCount, unresolvedConstantCount, resolvedConstantCount: 0, detectedVia: [] });

describe('railsNoteLines (RAILS-009)', () => {
  it('formats one line per app in the epic §6 wording', () => {
    expect(railsNoteLines([app('apps/shop', 42, 3, 7)])).toEqual([
      'Rails app detected at apps/shop · 42 routes (3 skipped as dynamic) · 7 constants unresolved',
    ]);
  });

  it('names the repository root for the root app', () => {
    expect(railsNoteLines([app('', 5, 0, 0)])).toEqual([
      `Rails app detected at ${REPO_ROOT_LABEL} · 5 routes (0 skipped as dynamic) · 0 constants unresolved`,
    ]);
  });

  it('uses the singular for one route and one constant', () => {
    expect(railsNoteLines([app('a', 1, 1, 1)])).toEqual([
      'Rails app detected at a · 1 route (1 skipped as dynamic) · 1 constant unresolved',
    ]);
  });

  it('keeps every app of a monorepo, in order', () => {
    expect(railsNoteLines([app('a', 1, 0, 0), app('b', 2, 0, 0)]).map((l) => l.split(' · ')[0])).toEqual([
      'Rails app detected at a',
      'Rails app detected at b',
    ]);
  });

  it('returns [] for a non-Rails repo or a bad answer', () => {
    expect(railsNoteLines([])).toEqual([]);
    expect(railsNoteLines(null)).toEqual([]);
    expect(railsNoteLines(undefined)).toEqual([]);
    expect(railsNoteLines([null, { root: 7 }])).toEqual([]);
  });
});
