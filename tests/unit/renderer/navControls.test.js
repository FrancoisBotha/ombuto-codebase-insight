// @vitest-environment happy-dom
// NAV-002 (epic 23 FR-156): the Back / Forward control rules shared by the
// title bar, App.vue's shortcuts and mouse buttons, and the command palette.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { palItems } from '../../../src/renderer/lib/palette.js';
import {
  navShortcut, isTypingTarget, closeOpenPanel, navigate, createNavDispatcher, screenTitle, navTooltip,
} from '../../../src/renderer/lib/navControls.js';

const key = (k, mods = {}) => ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

describe('navShortcut', () => {
  it('maps Alt+Left / Alt+Right to back / forward', () => {
    expect(navShortcut(key('ArrowLeft', { altKey: true }), false)).toBe('back');
    expect(navShortcut(key('ArrowRight', { altKey: true }), false)).toBe('forward');
  });

  it('maps Cmd+[ / Cmd+] on macOS only', () => {
    expect(navShortcut(key('[', { metaKey: true }), true)).toBe('back');
    expect(navShortcut(key(']', { metaKey: true }), true)).toBe('forward');
    expect(navShortcut(key('[', { metaKey: true }), false)).toBe(null);
    expect(navShortcut(key('[', { ctrlKey: true }), false)).toBe(null);
  });

  it('ignores plain arrows and arrows with other modifiers', () => {
    expect(navShortcut(key('ArrowLeft'), false)).toBe(null);
    expect(navShortcut(key('ArrowLeft', { altKey: true, shiftKey: true }), false)).toBe(null);
    expect(navShortcut(key('ArrowLeft', { altKey: true, ctrlKey: true }), false)).toBe(null);
  });
});

describe('isTypingTarget', () => {
  it('is true for text inputs, textareas and contenteditable', () => {
    const text = document.createElement('input');
    const search = document.createElement('input');
    search.type = 'search';
    const area = document.createElement('textarea');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    expect(isTypingTarget(text)).toBe(true);
    expect(isTypingTarget(search)).toBe(true);
    expect(isTypingTarget(area)).toBe(true);
    expect(isTypingTarget(editable)).toBe(true);
  });

  it('is false for buttons, checkboxes and plain elements', () => {
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    expect(isTypingTarget(cb)).toBe(false);
    expect(isTypingTarget(document.createElement('button'))).toBe(false);
    expect(isTypingTarget(document.body)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('screen titles and tooltips', () => {
  it('uses the sidebar titles', () => {
    expect(screenTitle('hotspots')).toBe('Hotspots');
    expect(screenTitle('file')).toBe('Files');
    expect(screenTitle('settings')).toBe('Settings');
    expect(screenTitle('repo-settings')).toBe('Repository Settings'); // REPSET-003
    expect(screenTitle('history')).toBe('Commit History');
  });

  it('names the destination and the shortcut', () => {
    expect(navTooltip('back', 'hotspots', false)).toBe('Back to Hotspots (Alt+←)');
    expect(navTooltip('forward', 'file', false)).toBe('Forward to Files (Alt+→)');
    expect(navTooltip('back', 'hotspots', true)).toBe('Back to Hotspots (⌘[)');
    expect(navTooltip('back', null, false)).toBe('Back (Alt+←)');
  });
});

describe('navigate and the panel-close rule', () => {
  let store;
  beforeEach(() => {
    setActivePinia(createPinia());
    store = useInsightStore();
    store.clearHistory();
    store.go('hotspots', { sel: 'src/a.js', metric: 'churn' });
    store.go('file', { fsel: 'src/a.js' });
  });

  it('Back navigates when no panel is open', () => {
    navigate(store, 'back');
    expect(store.scr).toBe('hotspots');
    expect(store.state.sel).toBe('src/a.js');
    navigate(store, 'forward');
    expect(store.scr).toBe('file');
  });

  it.each([
    ['the command palette', { pal: true }, 'pal'],
    ['the export menu', { exportOpen: true }, 'exportOpen'],
  ])('Back closes %s instead of navigating', (_name, open, flag) => {
    store.setState(open);
    navigate(store, 'back');
    expect(store.state[flag]).toBe(false);
    expect(store.scr).toBe('file');
    expect(store.canBack).toBe(true);
    navigate(store, 'back');
    expect(store.scr).toBe('hotspots');
  });

  it('closeOpenPanel reports whether something was closed', () => {
    expect(closeOpenPanel(store)).toBe(false);
    store.setState({ pal: true });
    expect(closeOpenPanel(store)).toBe(true);
  });
});

describe('createNavDispatcher (one mouse press arrives twice on Windows)', () => {
  it('handles a mouse button and its app-command once', () => {
    let t = 1000;
    const run = vi.fn();
    const d = createNavDispatcher(run, { now: () => t });
    d.fromMouse('back');
    t += 5;
    d.fromAppCommand('back');
    expect(run.mock.calls).toEqual([['back']]);
  });

  it('handles the app-command first, then skips the matching mouse event', () => {
    let t = 0;
    const run = vi.fn();
    const d = createNavDispatcher(run, { now: () => t });
    d.fromAppCommand('forward');
    t += 3;
    d.fromMouse('forward');
    expect(run.mock.calls).toEqual([['forward']]);
  });

  it('two presses in a row navigate twice', () => {
    let t = 0;
    const run = vi.fn();
    const d = createNavDispatcher(run, { now: () => t });
    d.fromMouse('back'); t += 2; d.fromAppCommand('back');
    t += 150;
    d.fromMouse('back'); t += 2; d.fromAppCommand('back');
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a single source (macOS, Linux without app-command) always navigates', () => {
    let t = 0;
    const run = vi.fn();
    const d = createNavDispatcher(run, { now: () => t });
    d.fromMouse('back'); t += 50; d.fromMouse('back');
    expect(run).toHaveBeenCalledTimes(2);
    t += 5000;
    d.fromAppCommand('forward'); t += 50; d.fromAppCommand('forward');
    expect(run).toHaveBeenCalledTimes(4);
  });

  it('does not pair opposite directions', () => {
    let t = 0;
    const run = vi.fn();
    const d = createNavDispatcher(run, { now: () => t });
    d.fromMouse('back'); t += 2; d.fromAppCommand('forward');
    expect(run.mock.calls).toEqual([['back'], ['forward']]);
  });
});

describe('command palette entries', () => {
  let store;
  beforeEach(() => {
    setActivePinia(createPinia());
    store = useInsightStore();
    store.clearHistory();
    store.go('hotspots', { sel: 'src/a.js' });
    store.go('architecture');
  });

  const find = (label) => palItems(store).find((i) => i.label === label);

  it('has "Go back" and "Go forward"', () => {
    expect(find('Go back')).toBeTruthy();
    expect(find('Go forward')).toBeTruthy();
  });

  it('"Go back" navigates back (not just closing the palette) and "Go forward" reverses it', () => {
    store.setState({ pal: true });
    find('Go back').run();
    expect(store.state.pal).toBe(false);
    expect(store.scr).toBe('hotspots');
    store.setState({ pal: true });
    find('Go forward').run();
    expect(store.state.pal).toBe(false);
    expect(store.scr).toBe('architecture');
  });

  it('matches the palette query', () => {
    store.setState({ q: 'back' });
    const labels = palItems(store).map((i) => i.label);
    expect(labels).toContain('Go back');
    expect(labels).not.toContain('Go forward');
  });
});
