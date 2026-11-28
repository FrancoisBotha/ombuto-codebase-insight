// Machine-authored and agent-assisted lines of one file (AUTHID-006, epic 46 FR-226).
import { describe, it, expect } from 'vitest';
import { computeMachineLines } from '../../../../src/worker/transform/machineAuthorship.js';

const AGENT_TRAILER = 'Work.\n\nCo-authored-by: Claude <noreply@anthropic.com>';
const identities = new Map([
  [1, { identityId: 1, kind: 'human' }],
  [2, { identityId: 2, kind: 'agent' }],
  [3, { identityId: 3, kind: 'bot' }],
  [4, { identityId: 1, kind: 'human' }],
]);

describe('computeMachineLines', () => {
  it('counts bot and agent lines as machine and human lines with an agent co-author as assisted', () => {
    const rows = [
      { commitSha: 'a', authorId: 1, body: null, lines: 10 },
      { commitSha: 'b', authorId: 2, body: null, lines: 5 },
      { commitSha: 'c', authorId: 3, body: null, lines: 2 },
      { commitSha: 'd', authorId: 4, body: AGENT_TRAILER, lines: 7 },
    ];
    expect(computeMachineLines(rows, identities)).toEqual({ machineLines: 7, assistedLines: 7, blamedLines: 24 });
  });

  it('an agent-authored commit with an agent trailer is machine, not also assisted', () => {
    const rows = [{ commitSha: 'b', authorId: 2, body: AGENT_TRAILER, lines: 5 }];
    expect(computeMachineLines(rows, identities)).toEqual({ machineLines: 5, assistedLines: 0, blamedLines: 5 });
  });

  it('returns 0 and 0 for a blamed file with no machine or assisted line', () => {
    const rows = [{ commitSha: 'a', authorId: 1, body: 'Co-authored-by: Bob <bob@example.com>', lines: 3 }];
    expect(computeMachineLines(rows, identities)).toEqual({ machineLines: 0, assistedLines: 0, blamedLines: 3 });
  });

  it('treats an author missing from identities as human', () => {
    const rows = [{ commitSha: 'x', authorId: 99, body: AGENT_TRAILER, lines: 4 }];
    expect(computeMachineLines(rows, new Map())).toEqual({ machineLines: 0, assistedLines: 4, blamedLines: 4 });
  });

  it('machine + assisted never exceeds the blamed lines', () => {
    const kinds = ['human', 'agent', 'bot'];
    const bodies = [null, AGENT_TRAILER, 'Co-authored-by: Bob <b@x.io>'];
    const ids = new Map(kinds.map((kind, i) => [i, { identityId: i, kind }]));
    for (let seed = 0; seed < 50; seed++) {
      const rows = Array.from({ length: 6 }, (_, i) => ({
        commitSha: `s${seed}-${i}`,
        authorId: (seed + i) % 3,
        body: bodies[(seed * 7 + i) % 3],
        lines: ((seed + 1) * (i + 3)) % 11,
      }));
      const r = computeMachineLines(rows, ids);
      expect(r.machineLines + r.assistedLines).toBeLessThanOrEqual(r.blamedLines);
    }
  });
});
