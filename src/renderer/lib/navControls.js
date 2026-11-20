// Back / Forward controls (epic 23 FR-156, NAV-002): the rules shared by the
// title-bar buttons, App.vue's shortcuts and mouse buttons, and main's
// forwarded app-command events. The history itself lives in insightStore.js.
import { NAV } from './constants.js';

/** Screen titles as the sidebar shows them, for tooltips. */
const TITLES = {
  ...Object.fromEntries(NAV.map((n) => [n.id, n.label])),
  settings: 'Settings',
  indexing: 'Indexing',
  welcome: 'Welcome',
};

export function screenTitle(id) {
  return TITLES[id] || id || '';
}

/** True on macOS (Cmd+[ / Cmd+] and ⌘ hints). */
export function isMacPlatform(nav = globalThis.navigator) {
  return /mac/i.test(nav?.platform || '');
}

/** The shortcut hint shown in tooltips and the palette. */
export function navHint(dir, mac) {
  if (mac) return dir === 'back' ? '⌘[' : '⌘]';
  return dir === 'back' ? 'Alt+←' : 'Alt+→';
}

/** "Back to Hotspots (Alt+←)"; without a destination just "Back (Alt+←)". */
export function navTooltip(dir, screen, mac) {
  const verb = dir === 'back' ? 'Back' : 'Forward';
  const to = screen ? ' to ' + screenTitle(screen) : '';
  return verb + to + ' (' + navHint(dir, mac) + ')';
}

/** 'back' | 'forward' for Alt+Left / Alt+Right (and Cmd+[ / Cmd+] on macOS), else null. */
export function navShortcut(e, mac) {
  if (!e || e.shiftKey) return null;
  if (e.altKey && !e.ctrlKey && !e.metaKey) {
    if (e.key === 'ArrowLeft') return 'back';
    if (e.key === 'ArrowRight') return 'forward';
  }
  if (mac && e.metaKey && !e.altKey && !e.ctrlKey) {
    if (e.key === '[') return 'back';
    if (e.key === ']') return 'forward';
  }
  return null;
}

const NON_TEXT_INPUTS = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image', 'hidden']);

/** True while the user is typing: a text input, a textarea or a contenteditable element. */
export function isTypingTarget(t) {
  if (!t || !t.tagName) return false;
  const tag = t.tagName.toLowerCase();
  if (tag === 'textarea') return true;
  if (tag === 'input') return !NON_TEXT_INPUTS.has((t.getAttribute('type') || 'text').toLowerCase());
  return t.isContentEditable === true || t.getAttribute?.('contenteditable') === 'true';
}

/**
 * Closes the open modal panel (Repository Settings, the command palette or
 * the export menu), as Esc does. Returns true when one was closed.
 */
export function closeOpenPanel(store) {
  const S = store.state;
  if (S.rset) { store.closeRepoSettings(); return true; }
  if (S.pal) { store.setState({ pal: false }); return true; }
  if (S.exportOpen) { store.setState({ exportOpen: false }); return true; }
  return false;
}

/** Back (closing an open panel first, instead of navigating) or Forward. */
export function navigate(store, dir) {
  if (dir === 'back') {
    if (!closeOpenPanel(store)) store.back();
  } else if (dir === 'forward') {
    store.forward();
  }
}

/** How close a mouse event and its app-command must be to count as one press. */
export const PAIR_WINDOW_MS = 300;

/**
 * On Windows one press of a mouse side button arrives twice: as a DOM mouse
 * event (button 3/4) and as main's forwarded app-command. The dispatcher runs
 * `run(dir)` once per press: an event from one source that matches an
 * unpaired, recent event from the other source in the same direction is
 * the same press and is dropped.
 */
export function createNavDispatcher(run, { now = () => Date.now(), windowMs = PAIR_WINDOW_MS } = {}) {
  let recent = [];
  function handle(source, dir) {
    const t = now();
    recent = recent.filter((r) => t - r.t <= windowMs);
    const i = recent.findIndex((r) => r.source !== source && r.dir === dir);
    if (i >= 0) {
      recent.splice(i, 1);
      return;
    }
    recent.push({ source, dir, t });
    run(dir);
  }
  return {
    fromMouse: (dir) => handle('mouse', dir),
    fromAppCommand: (dir) => handle('app-command', dir),
  };
}
