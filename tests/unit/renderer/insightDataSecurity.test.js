// @vitest-environment happy-dom
// SECF-010: the security findings data-seam functions call
// window.insight.security.* and resolve to the plain object main answers, or
// to null without a bridge, on a null answer or on an IPC error.
import { describe, it, expect, vi, afterEach } from 'vitest';
import * as data from '../../../src/renderer/data/insightData.js';

const CALLS = [
  ['fetchSecurityStats', 'stats', []],
  ['fetchSecurityFindings', 'findings', [{ severity: 'high', suppressed: true, limit: 10 }]],
  ['fetchSecurityFinding', 'finding', [42]],
  ['fetchFileSecurityLines', 'fileLines', ['src/users.js']],
];

describe('insightData.js security seam (epic 29)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it.each(CALLS)('%s calls security.%s with its arguments and resolves to the plain result', async (fn, method, args) => {
    const result = { commitSha: 'a'.repeat(40), findings: [], ok: method };
    window.insight = { security: { [method]: vi.fn(async () => result) } };
    const got = await data[fn](...args);
    expect(got).toEqual(result);
    expect(Object.getPrototypeOf(got)).toBe(Object.prototype);
    expect(window.insight.security[method]).toHaveBeenCalledWith(...args);
  });

  it.each(CALLS)('%s resolves to null without a bridge, a null answer or an IPC error', async (fn, method, args) => {
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { security: { [method]: vi.fn(async () => null) } };
    await expect(data[fn](...args)).resolves.toBeNull();
    window.insight = { security: { [method]: vi.fn(async () => { throw new Error('boom'); }) } };
    await expect(data[fn](...args)).resolves.toBeNull();
  });

  it('fetchSecurityFindings calls the bridge without options when none are given', async () => {
    window.insight = { security: { findings: vi.fn(async () => ({ findings: [] })) } };
    await data.fetchSecurityFindings();
    expect(window.insight.security.findings).toHaveBeenCalledWith();
  });

  it('fetchFileSecurityLines and fetchSecurityFinding do not call the bridge without a path or id', async () => {
    window.insight = { security: { fileLines: vi.fn(async () => ({})), finding: vi.fn(async () => ({})) } };
    await expect(data.fetchFileSecurityLines('')).resolves.toBeNull();
    await expect(data.fetchFileSecurityLines(undefined)).resolves.toBeNull();
    await expect(data.fetchSecurityFinding(undefined)).resolves.toBeNull();
    await expect(data.fetchSecurityFinding('x')).resolves.toBeNull();
    expect(window.insight.security.fileLines).not.toHaveBeenCalled();
    expect(window.insight.security.finding).not.toHaveBeenCalled();
  });
});
