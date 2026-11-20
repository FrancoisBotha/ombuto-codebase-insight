// Back / Forward app-commands (epic 23 FR-156, NAV-002). On Windows (and
// Linux) the mouse side buttons also arrive as the BrowserWindow
// `app-command` events browser-backward / browser-forward. Main forwards them
// to that window's renderer on NAV_COMMAND_EVENT; the renderer pairs each one
// with the DOM mouse event of the same press, so a press navigates once.
import { IPC } from '../shared/ipcChannels.js';

const DIRECTIONS = { 'browser-backward': 'back', 'browser-forward': 'forward' };

/** 'back' | 'forward' for the browser app-commands, else null. */
export function navDirection(command) {
  return DIRECTIONS[command] || null;
}

/** Forwards `win`'s browser-backward / browser-forward app-commands to its renderer. */
export function attachNavCommands(win) {
  win.on('app-command', (_event, command) => {
    const dir = navDirection(command);
    if (dir && !win.isDestroyed()) win.webContents.send(IPC.NAV_COMMAND_EVENT, dir);
  });
}
