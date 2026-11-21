// MDPRV-005 (epic 28 FR-172): Markdown link targets in Files. Relative paths
// resolve against the open file's folder (. and .. normalised, never above the
// repo root), #L ranges become line-targeted opens, paths outside the repo file
// list are missing, anchors scroll, http(s) / mailto ask first, and anything
// else does nothing.
import { describe, it, expect } from 'vitest';
import { resolveRepoPath, repoFileSet, linkTarget } from '../../../src/renderer/lib/markdownLinks.js';
import { classifyLink } from '../../../src/renderer/lib/askMarkdown.js';

const tok = (href) => ({ type: 'link', href, text: href, ...classifyLink(href) });

const FILES = new Set(['README.md', 'docs/setup.md', 'docs/guide/intro.md', 'src/index.js', 'docs/x.md']);

describe('resolveRepoPath', () => {
  it('resolves against the folder of the open file', () => {
    expect(resolveRepoPath('README.md', 'docs/setup.md')).toBe('docs/setup.md');
    expect(resolveRepoPath('docs/guide/intro.md', 'setup.md')).toBe('docs/guide/setup.md');
  });

  it('normalises . and ..', () => {
    expect(resolveRepoPath('docs/setup.md', './x.md')).toBe('docs/x.md');
    expect(resolveRepoPath('docs/setup.md', '../src/index.js')).toBe('src/index.js');
    expect(resolveRepoPath('docs/guide/intro.md', '../../src/./index.js')).toBe('src/index.js');
    expect(resolveRepoPath('docs/setup.md', 'guide/../x.md')).toBe('docs/x.md');
    expect(resolveRepoPath('docs/setup.md', './/guide//intro.md')).toBe('docs/guide/intro.md');
  });

  it('treats a leading slash as the repo root', () => {
    expect(resolveRepoPath('docs/guide/intro.md', '/src/index.js')).toBe('src/index.js');
  });

  it('returns null for a path that escapes the repo root', () => {
    expect(resolveRepoPath('README.md', '../outside.md')).toBeNull();
    expect(resolveRepoPath('docs/setup.md', '../../etc/passwd')).toBeNull();
    expect(resolveRepoPath('docs/setup.md', 'a/../../../b.md')).toBeNull();
  });

  it('returns null for an empty result', () => {
    expect(resolveRepoPath('docs/setup.md', '')).toBeNull();
    expect(resolveRepoPath('docs/setup.md', '..')).toBeNull();
  });
});

describe('repoFileSet', () => {
  it('collects every file path in a nested tree', () => {
    const tree = {
      children: [
        { type: 'file', path: 'README.md' },
        { type: 'dir', path: 'docs', children: [{ type: 'file', path: 'docs/setup.md' }, { type: 'dir', path: 'docs/a', children: [{ type: 'file', path: 'docs/a/b.md' }] }] },
      ],
    };
    const s = repoFileSet(tree);
    expect([...s].sort()).toEqual(['README.md', 'docs/a/b.md', 'docs/setup.md']);
  });

  it('is null without a tree', () => {
    expect(repoFileSet(null)).toBeNull();
  });
});

describe('linkTarget', () => {
  const ctx = { from: 'docs/setup.md', files: FILES };

  it('opens a relative link to a repo file', () => {
    expect(linkTarget(tok('../src/index.js'), ctx)).toEqual({ action: 'open', path: 'src/index.js', start: null, end: null, anchor: null });
    expect(linkTarget(tok('./x.md'), ctx)).toMatchObject({ action: 'open', path: 'docs/x.md' });
    expect(linkTarget(tok('docs/setup.md'), { from: 'README.md', files: FILES })).toMatchObject({ action: 'open', path: 'docs/setup.md' });
  });

  it('turns #L10 and #L10-L20 into a line-targeted open', () => {
    expect(linkTarget(tok('../src/index.js#L10'), ctx)).toMatchObject({ action: 'open', path: 'src/index.js', start: 10, end: 10 });
    expect(linkTarget(tok('../src/index.js#L10-L20'), ctx)).toMatchObject({ action: 'open', path: 'src/index.js', start: 10, end: 20 });
  });

  it('keeps a heading anchor on a relative link', () => {
    expect(linkTarget(tok('../README.md#usage'), ctx)).toMatchObject({ action: 'open', path: 'README.md', anchor: 'usage', start: null });
  });

  it('marks a path not in the file list, or above the repo root, as missing', () => {
    expect(linkTarget(tok('nope.md'), ctx)).toEqual({ action: 'missing', path: 'docs/nope.md' });
    expect(linkTarget(tok('../../outside.md'), ctx)).toEqual({ action: 'missing', path: null });
    // A folder is not a file.
    expect(linkTarget(tok('guide'), ctx)).toMatchObject({ action: 'missing' });
  });

  it('never marks a resolvable path missing before the file list has loaded', () => {
    expect(linkTarget(tok('nope.md'), { from: 'docs/setup.md', files: null })).toMatchObject({ action: 'open', path: 'docs/nope.md' });
    expect(linkTarget(tok('../../outside.md'), { from: 'docs/setup.md', files: null })).toMatchObject({ action: 'missing' });
  });

  it('scrolls for an anchor link', () => {
    expect(linkTarget(tok('#installation'), ctx)).toEqual({ action: 'anchor', anchor: 'installation' });
  });

  it('asks before opening http, https and mailto links, naming the full URL', () => {
    expect(linkTarget(tok('https://example.com/a?b=1#c'), ctx)).toEqual({ action: 'external', url: 'https://example.com/a?b=1#c' });
    expect(linkTarget(tok('http://example.com'), ctx)).toEqual({ action: 'external', url: 'http://example.com' });
    expect(linkTarget(tok('mailto:dev@example.com'), ctx)).toEqual({ action: 'external', url: 'mailto:dev@example.com' });
  });

  it('does nothing for unsafe links, whatever the token claims', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', 'vbscript:x', 'file:///etc/passwd', '//evil.example/x']) {
      expect(linkTarget(tok(href), ctx)).toEqual({ action: 'none' });
      // A forged token claiming to be external or relative is re-checked.
      expect(linkTarget({ type: 'link', kind: 'external', href }, ctx)).toEqual({ action: 'none' });
    }
    expect(linkTarget({ type: 'link', kind: 'relative', href: 'javascript:alert(1)', path: 'javascript:alert(1)' }, ctx)).toEqual({ action: 'none' });
    expect(linkTarget(null, ctx)).toEqual({ action: 'none' });
  });
});
